"""Truck routing service generating up to 3 distinct route options.

Uses Valhalla public FOSSGIS truck routing (primary) with OSRM driving fallback
and orthogonal midpoint detour generation when fewer than 3 natural routes exist.
Extracts maneuver-level speed profiles so checkpoint ETAs track real highway speeds.
"""
from __future__ import annotations

import hashlib
import logging
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import polyline
from django.conf import settings
from django.core.cache import cache

from .http_client import get_http_session

logger = logging.getLogger(__name__)

EARTH_RADIUS_MILES = 3958.7613
METERS_PER_MILE = 1609.344
KM_TO_MILES = 0.621371192


@dataclass(frozen=True, slots=True)
class SampledCheckpoint:
    """Spatial + temporal checkpoint sampled every N miles along a route."""

    index: int
    mile: float
    lat: float
    lon: float
    elapsed_seconds: float


@dataclass(frozen=True, slots=True)
class RouteOptionData:
    """Normalized route representation with full polyline and cumulative profile."""

    route_id: str
    name: str
    source: str  # "valhalla_truck" | "osrm" | "detour"
    total_miles: float
    duration_seconds: float
    coordinates: list[tuple[float, float]]  # [(lat, lon), ...]
    cum_miles: list[float]
    cum_seconds: list[float]


class RoutingError(Exception):
    """Raised when no viable route can be computed between origin and destination."""


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in miles between two WGS84 coordinates."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_MILES * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _build_cum_miles(coords: list[tuple[float, float]]) -> list[float]:
    cum = [0.0]
    for i in range(1, len(coords)):
        d = haversine_miles(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
        cum.append(cum[-1] + d)
    return cum


def _extract_corridor_name(road_names: list[str], fallback: str) -> str:
    """Extract top major highway/interstate numbers or street names."""
    interstates: list[str] = []
    others: list[str] = []
    for raw in road_names:
        for segment in raw.split(";"):
            name = segment.strip()
            if not name:
                continue
            if name.startswith(("I-", "I ", "US-", "US ", "SR-", "State Route", "Highway")):
                if name not in interstates:
                    interstates.append(name)
            elif name not in others:
                others.append(name)
    chosen = interstates[:3] if interstates else others[:2]
    return " -> ".join(chosen) if chosen else fallback


def _parse_valhalla_trip(trip: dict, route_id: str, source: str) -> RouteOptionData | None:
    legs = trip.get("legs") or []
    if not legs:
        return None

    coords: list[tuple[float, float]] = []
    cum_seconds_by_idx: list[float] = []
    road_counts: dict[str, float] = {}
    leg_time_offset = 0.0
    total_duration = float(trip.get("summary", {}).get("time", 0.0))

    for leg in legs:
        shape = leg.get("shape")
        if not shape:
            continue
        leg_coords = polyline.decode(shape, 6)
        if not leg_coords:
            continue

        # Map vertex index -> elapsed seconds from maneuvers
        n_pts = len(leg_coords)
        leg_cum_dist = _build_cum_miles(leg_coords)
        leg_times = [0.0] * n_pts
        maneuvers = leg.get("maneuvers") or []
        if maneuvers:
            elapsed = 0.0
            for m in maneuvers:
                b_idx = max(0, min(n_pts - 1, int(m.get("begin_shape_index", 0))))
                e_idx = max(b_idx, min(n_pts - 1, int(m.get("end_shape_index", b_idx))))
                m_time = float(m.get("time", 0.0))
                m_len = float(m.get("length", 0.0))
                for s_name in m.get("street_names") or []:
                    road_counts[s_name] = road_counts.get(s_name, 0.0) + m_len

                span_dist = max(leg_cum_dist[e_idx] - leg_cum_dist[b_idx], 0.0)
                if e_idx == b_idx:
                    leg_times[b_idx] = elapsed
                else:
                    for k in range(b_idx, e_idx + 1):
                        if span_dist > 1e-6:
                            frac = (leg_cum_dist[k] - leg_cum_dist[b_idx]) / span_dist
                        else:
                            frac = (k - b_idx) / max(1, e_idx - b_idx)
                        leg_times[k] = elapsed + m_time * frac
                elapsed += m_time
            leg_total = float(leg.get("summary", {}).get("time", elapsed)) or elapsed
        else:
            leg_total = float(leg.get("summary", {}).get("time", total_duration))
            tot_d = max(leg_cum_dist[-1], 1e-6)
            leg_times = [leg_total * (d / tot_d) for d in leg_cum_dist]

        # Stitch consecutive legs cleanly without duplicating shared joint vertex
        start_slice = 1 if coords else 0
        for idx in range(start_slice, n_pts):
            coords.append(leg_coords[idx])
            cum_seconds_by_idx.append(leg_time_offset + leg_times[idx])
        leg_time_offset += leg_total

    if len(coords) < 2:
        return None

    cum_miles = _build_cum_miles(coords)
    summary_miles = float(trip.get("summary", {}).get("length", 0.0)) * KM_TO_MILES
    total_miles = summary_miles if summary_miles > 0 else cum_miles[-1]
    if cum_miles[-1] > 0 and total_miles > 0:
        scale = total_miles / cum_miles[-1]
        cum_miles = [m * scale for m in cum_miles]

    top_roads = [k for k, _ in sorted(road_counts.items(), key=lambda kv: kv[1], reverse=True)]
    name = _extract_corridor_name(top_roads, f"Route {route_id}")
    final_duration = total_duration if total_duration > 0 else cum_seconds_by_idx[-1]

    return RouteOptionData(
        route_id=route_id,
        name=name,
        source=source,
        total_miles=round(total_miles, 2),
        duration_seconds=round(final_duration, 1),
        coordinates=coords,
        cum_miles=cum_miles,
        cum_seconds=cum_seconds_by_idx,
    )


def _query_valhalla(
    waypoints: list[tuple[float, float]],
    load_weight_lb: float,
    alternatives: int = 0,
) -> list[RouteOptionData]:
    # Gross weight = tractor/trailer tare (~34,000 lb) + cargo weight, converted to metric tonnes
    gross_tonnes = round((34_000.0 + max(0.0, load_weight_lb)) * 0.00045359237, 2)
    payload: dict = {
        "locations": [{"lat": lat, "lon": lon} for lat, lon in waypoints],
        "costing": "truck",
        "costing_options": {
            "truck": {
                "height": 4.11,
                "width": 2.6,
                "length": 21.6,
                "weight": min(gross_tonnes, 40.0),
                "axle_load": 9.0,
            }
        },
        "units": "kilometers",
    }
    if alternatives > 0 and len(waypoints) == 2:
        payload["alternatives"] = alternatives

    resp = get_http_session().post(
        f"{settings.VALHALLA_BASE_URL}/route",
        json=payload,
        headers={
            "X-Client-Id": "spotter-weather-truck-routing",
        },
        timeout=(4.0, min(10.0, settings.EXTERNAL_HTTP_TIMEOUT_SECONDS)),
    )
    resp.raise_for_status()
    data = resp.json()

    parsed: list[RouteOptionData] = []
    if "trip" in data:
        r = _parse_valhalla_trip(data["trip"], "valhalla-0", "valhalla_truck")
        if r:
            parsed.append(r)
    for i, alt in enumerate(data.get("alternates") or [], start=1):
        alt_trip = alt.get("trip") if isinstance(alt, dict) and "trip" in alt else alt
        if isinstance(alt_trip, dict):
            r = _parse_valhalla_trip(alt_trip, f"valhalla-{i}", "valhalla_truck")
            if r:
                parsed.append(r)
    return parsed


def _parse_osrm_route(route: dict, route_id: str, source: str) -> RouteOptionData | None:
    geom = route.get("geometry", {})
    raw_coords = geom.get("coordinates") or []
    if len(raw_coords) < 2:
        return None
    coords = [(float(c[1]), float(c[0])) for c in raw_coords]
    cum_miles = _build_cum_miles(coords)
    total_miles = float(route.get("distance", 0.0)) / METERS_PER_MILE
    total_duration = float(route.get("duration", 0.0))
    if cum_miles[-1] > 0 and total_miles > 0:
        scale = total_miles / cum_miles[-1]
        cum_miles = [m * scale for m in cum_miles]

    # Build step-level speed profile across polyline vertices
    cum_seconds = [0.0] * len(coords)
    road_counts: dict[str, float] = {}
    steps_flat: list[tuple[float, float, str]] = []
    for leg in route.get("legs") or []:
        for step in leg.get("steps") or []:
            dist_mi = float(step.get("distance", 0.0)) / METERS_PER_MILE
            dur_s = float(step.get("duration", 0.0))
            name = (step.get("name") or step.get("ref") or "").strip()
            if name:
                road_counts[name] = road_counts.get(name, 0.0) + dist_mi
            steps_flat.append((dist_mi, dur_s, name))

    if steps_flat and cum_miles[-1] > 0:
        # Map cumulative step distance -> cumulative step time, then interpolate at cum_miles
        step_d = [0.0]
        step_t = [0.0]
        for d_mi, d_s, _ in steps_flat:
            step_d.append(step_d[-1] + d_mi)
            step_t.append(step_t[-1] + d_s)
        step_scale = total_miles / max(step_d[-1], 1e-6)
        step_d = [d * step_scale for d in step_d]

        s_idx = 0
        for v_idx, m in enumerate(cum_miles):
            while s_idx < len(step_d) - 2 and step_d[s_idx + 1] < m:
                s_idx += 1
            d0, d1 = step_d[s_idx], step_d[s_idx + 1]
            t0, t1 = step_t[s_idx], step_t[s_idx + 1]
            frac = (m - d0) / max(d1 - d0, 1e-6) if d1 > d0 else 0.0
            frac = max(0.0, min(1.0, frac))
            cum_seconds[v_idx] = t0 + frac * (t1 - t0)
    else:
        tot = max(cum_miles[-1], 1e-6)
        cum_seconds = [total_duration * (m / tot) for m in cum_miles]

    top_roads = [k for k, _ in sorted(road_counts.items(), key=lambda kv: kv[1], reverse=True)]
    name = _extract_corridor_name(top_roads, f"Route {route_id}")
    return RouteOptionData(
        route_id=route_id,
        name=name,
        source=source,
        total_miles=round(total_miles, 2),
        duration_seconds=round(total_duration, 1),
        coordinates=coords,
        cum_miles=cum_miles,
        cum_seconds=cum_seconds,
    )


def _query_osrm(waypoints: list[tuple[float, float]], alternatives: int = 3) -> list[RouteOptionData]:
    coord_str = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in waypoints)
    params = {
        "alternatives": str(alternatives) if len(waypoints) == 2 else "false",
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
    }
    resp = get_http_session().get(
        f"{settings.OSRM_BASE_URL}/route/v1/driving/{coord_str}",
        params=params,
        timeout=(4.0, min(10.0, settings.EXTERNAL_HTTP_TIMEOUT_SECONDS)),
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") != "Ok":
        return []
    routes: list[RouteOptionData] = []
    for idx, r in enumerate(data.get("routes") or []):
        parsed = _parse_osrm_route(r, f"osrm-{idx}", "osrm")
        if parsed:
            routes.append(parsed)
    return routes


def _query_mapbox(waypoints: list[tuple[float, float]]) -> list[RouteOptionData]:
    """Optional high-SLA Mapbox Directions provider when MAPBOX_ACCESS_TOKEN is configured."""
    token = getattr(settings, "MAPBOX_ACCESS_TOKEN", "")
    if not token:
        return []
    coord_str = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in waypoints)
    resp = get_http_session().get(
        f"https://api.mapbox.com/directions/v5/mapbox/driving/{coord_str}",
        params={
            "alternatives": "true" if len(waypoints) == 2 else "false",
            "geometries": "geojson",
            "overview": "full",
            "steps": "true",
            "access_token": token,
        },
        timeout=settings.EXTERNAL_HTTP_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    data = resp.json()
    routes: list[RouteOptionData] = []
    for idx, r in enumerate(data.get("routes") or []):
        parsed = _parse_osrm_route(r, f"mapbox-{idx}", "mapbox")
        if parsed:
            routes.append(parsed)
    return routes


def _subsample_points(coords: list[tuple[float, float]], count: int = 24) -> list[tuple[float, float]]:
    if len(coords) <= count:
        return coords
    step = (len(coords) - 1) / (count - 1)
    return [coords[round(i * step)] for i in range(count)]


def _routes_are_too_similar(
    a: RouteOptionData,
    b: RouteOptionData,
    threshold_miles: float,
    overlap_ratio: float = 0.85,
) -> bool:
    """Check if >=overlap_ratio of subsampled points of b stay within threshold_miles of route a."""
    pts_a = _subsample_points(a.coordinates, 32)
    pts_b = _subsample_points(b.coordinates, 24)
    close_count = 0
    for lat_b, lon_b in pts_b:
        min_d = min(haversine_miles(lat_b, lon_b, lat_a, lon_a) for lat_a, lon_a in pts_a)
        if min_d <= threshold_miles:
            close_count += 1
    return (close_count / max(1, len(pts_b))) >= overlap_ratio


def _generate_perpendicular_vias(
    origin: tuple[float, float],
    destination: tuple[float, float],
) -> list[tuple[float, float]]:
    """Compute left/right perpendicular detour waypoints along trip chord (handles coastlines/lakes)."""
    lat1, lon1 = origin
    lat2, lon2 = destination
    mid_lat = (lat1 + lat2) / 2.0
    cos_lat = max(0.2, math.cos(math.radians(mid_lat)))

    dx = (lon2 - lon1) * cos_lat
    dy = lat2 - lat1
    chord = math.hypot(dx, dy)
    if chord < 0.05:
        return []

    # Orthogonal unit vector in scaled degree space
    px = -dy / chord
    py = dx / chord

    vias: list[tuple[float, float]] = []
    # Try symmetric midpoint detours plus 1/3 and 2/3 asymmetric shifts so coastlines/lakes still find inland corridors
    specs = (
        (0.50, 0.12),
        (0.50, -0.12),
        (0.50, 0.24),
        (0.50, -0.24),
        (0.35, 0.30),
        (0.35, -0.30),
        (0.65, 0.30),
        (0.65, -0.30),
    )
    for along, fraction in specs:
        base_lat = lat1 + (lat2 - lat1) * along
        base_lon = lon1 + (lon2 - lon1) * along
        via_lat = max(-85.0, min(85.0, base_lat + py * chord * fraction))
        via_lon = max(-179.9, min(179.9, base_lon + (px * chord * fraction) / cos_lat))
        vias.append((round(via_lat, 5), round(via_lon, 5)))
    return vias


def fetch_three_routes(
    origin: tuple[float, float],
    destination: tuple[float, float],
    load_weight_lb: float,
) -> list[RouteOptionData]:
    """Generate up to 3 distinct route options between origin and destination."""
    weight_bucket = int(load_weight_lb // 5000)
    raw_key = f"{origin[0]:.4f},{origin[1]:.4f}->{destination[0]:.4f},{destination[1]:.4f}:{weight_bucket}"
    cache_key = "routes:" + hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:24]
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    candidates: list[RouteOptionData] = []
    valhalla_ok = False

    def _safe_valhalla_primary() -> tuple[bool, list[RouteOptionData]]:
        try:
            return True, _query_valhalla([origin, destination], load_weight_lb, alternatives=2)
        except Exception as exc:
            logger.warning("Valhalla primary routing failed: %s", exc)
            return False, []

    def _safe_osrm_primary() -> list[RouteOptionData]:
        try:
            return _query_osrm([origin, destination], alternatives=3)
        except Exception as exc:
            logger.warning("OSRM fallback routing failed: %s", exc)
            return []

    def _safe_mapbox_primary() -> list[RouteOptionData]:
        if not getattr(settings, "MAPBOX_ACCESS_TOKEN", ""):
            return []
        try:
            return _query_mapbox([origin, destination])
        except Exception as exc:
            logger.warning("Mapbox primary routing failed: %s", exc)
            return []

    # 1. Query Valhalla (truck), OSRM, and optional Mapbox in parallel to slash cold latency
    with ThreadPoolExecutor(max_workers=3) as pool:
        mb_fut = pool.submit(_safe_mapbox_primary)
        val_fut = pool.submit(_safe_valhalla_primary)
        osrm_fut = pool.submit(_safe_osrm_primary)
        mb_routes = mb_fut.result()
        valhalla_ok, val_routes = val_fut.result()
        osrm_routes = osrm_fut.result()

    candidates.extend(val_routes)
    candidates.extend(mb_routes)
    candidates.extend(osrm_routes)

    chord_miles = haversine_miles(origin[0], origin[1], destination[0], destination[1])
    similarity_threshold = max(3.0, min(22.0, chord_miles * 0.045))

    distinct: list[RouteOptionData] = []
    near_candidates: list[RouteOptionData] = []
    for c in candidates:
        if c.total_miles <= 0.1:
            continue
        if not any(_routes_are_too_similar(existing, c, similarity_threshold, 0.82) for existing in distinct):
            distinct.append(c)
        else:
            near_candidates.append(c)
        if len(distinct) == 3:
            break

    # 2. Synthesize corridor alternatives via perpendicular detours (Wave 1 then Wave 2 only if needed)
    if len(distinct) < 3:
        all_vias = _generate_perpendicular_vias(origin, destination)
        wave1_vias = all_vias[:4]
        wave2_vias = all_vias[4:]

        def _fetch_detour(via: tuple[float, float]) -> RouteOptionData | None:
            if valhalla_ok:
                try:
                    res = _query_valhalla([origin, via, destination], load_weight_lb, alternatives=0)
                    if res:
                        r = res[0]
                        return RouteOptionData(
                            route_id=r.route_id,
                            name=r.name,
                            source="valhalla_truck",
                            total_miles=r.total_miles,
                            duration_seconds=r.duration_seconds,
                            coordinates=r.coordinates,
                            cum_miles=r.cum_miles,
                            cum_seconds=r.cum_seconds,
                        )
                except Exception:
                    pass
            try:
                res = _query_osrm([origin, via, destination], alternatives=1)
                if res:
                    r = res[0]
                    return RouteOptionData(
                        route_id=r.route_id,
                        name=r.name,
                        source="osrm_detour",
                        total_miles=r.total_miles,
                        duration_seconds=r.duration_seconds,
                        coordinates=r.coordinates,
                        cum_miles=r.cum_miles,
                        cum_seconds=r.cum_seconds,
                    )
            except Exception:
                pass
            return None

        base_miles = distinct[0].total_miles if distinct else chord_miles
        for wave in (wave1_vias, wave2_vias):
            if len(distinct) >= 3 or not wave:
                break
            with ThreadPoolExecutor(max_workers=2) as pool:
                detour_results = list(pool.map(_fetch_detour, wave))
            for dr in detour_results:
                if dr is None:
                    continue
                # Reject wildly inefficient detours (>1.65x primary distance)
                if base_miles > 0 and dr.total_miles > base_miles * 1.65:
                    continue
                if not any(_routes_are_too_similar(existing, dr, similarity_threshold, 0.82) for existing in distinct):
                    distinct.append(dr)
                else:
                    near_candidates.append(dr)
                if len(distinct) == 3:
                    break

    # Pass 2: if strict divergence yielded <3 (e.g. coastal/lake corridors), admit non-identical viable alternatives
    if len(distinct) < 3 and near_candidates:
        for cand in near_candidates:
            is_exact_dup = any(
                _routes_are_too_similar(existing, cand, max(1.0, similarity_threshold * 0.5), 0.95)
                and abs(existing.total_miles - cand.total_miles) < max(2.0, existing.total_miles * 0.015)
                for existing in distinct
            )
            if not is_exact_dup:
                distinct.append(cand)
            if len(distinct) == 3:
                break

    # If still fewer than 3 because geometry really only supports 1-2 paths, allow remaining
    # non-identical-distance candidates up to 3 only if reasonably distinct in duration/miles.
    if not distinct:
        raise RoutingError("Unable to compute drivable truck routes between these locations.")

    # Normalize route IDs and ensure unique human-readable labels without rank-number confusion
    normalized: list[RouteOptionData] = []
    base_avg_lat = sum(c[0] for c in distinct[0].coordinates) / max(1, len(distinct[0].coordinates))
    seen_names: dict[str, int] = {}
    for idx, r in enumerate(distinct[:3], start=1):
        label = r.name
        if label in seen_names:
            seen_names[label] += 1
            r_avg_lat = sum(c[0] for c in r.coordinates) / max(1, len(r.coordinates))
            if r_avg_lat > base_avg_lat + 0.15:
                suffix = "North Alt"
            elif r_avg_lat < base_avg_lat - 0.15:
                suffix = "South Alt"
            else:
                suffix = f"Alt {seen_names[label]}"
            label = f"{label} ({suffix})"
        else:
            seen_names[label] = 1
        normalized.append(
            RouteOptionData(
                route_id=f"route-{idx}",
                name=label,
                source=r.source,
                total_miles=r.total_miles,
                duration_seconds=r.duration_seconds,
                coordinates=r.coordinates,
                cum_miles=r.cum_miles,
                cum_seconds=r.cum_seconds,
            )
        )

    cache.set(cache_key, normalized, timeout=60 * 60 * 6)
    return normalized


def sample_route_checkpoints(
    route: RouteOptionData,
    interval_miles: int,
) -> list[SampledCheckpoint]:
    """Sample route coordinates and interpolated ETAs every `interval_miles` (10 / 25 / 50)."""
    total = route.total_miles
    if total <= 0 or len(route.coordinates) < 2:
        lat, lon = route.coordinates[0]
        return [SampledCheckpoint(index=0, mile=0.0, lat=lat, lon=lon, elapsed_seconds=0.0)]

    targets: list[float] = [0.0]
    m = float(interval_miles)
    while m < total - 1.0:
        targets.append(m)
        m += float(interval_miles)
    if targets[-1] < total - 0.1:
        targets.append(total)

    checkpoints: list[SampledCheckpoint] = []
    v_idx = 0
    n = len(route.coordinates)
    cum_m = route.cum_miles
    cum_t = route.cum_seconds

    for cp_idx, target_mile in enumerate(targets):
        while v_idx < n - 2 and cum_m[v_idx + 1] < target_mile:
            v_idx += 1
        m0, m1 = cum_m[v_idx], cum_m[v_idx + 1]
        frac = (target_mile - m0) / max(m1 - m0, 1e-6) if m1 > m0 else 0.0
        frac = max(0.0, min(1.0, frac))

        lat = route.coordinates[v_idx][0] + frac * (route.coordinates[v_idx + 1][0] - route.coordinates[v_idx][0])
        lon = route.coordinates[v_idx][1] + frac * (route.coordinates[v_idx + 1][1] - route.coordinates[v_idx][1])
        elapsed = cum_t[v_idx] + frac * (cum_t[v_idx + 1] - cum_t[v_idx])
        checkpoints.append(
            SampledCheckpoint(
                index=cp_idx,
                mile=round(target_mile, 2),
                lat=round(lat, 5),
                lon=round(lon, 5),
                elapsed_seconds=round(elapsed, 1),
            )
        )
    return checkpoints
