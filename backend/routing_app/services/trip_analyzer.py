"""Orchestrates geocoding, 3-route generation, ETA weather sampling, risk rules, and ranking."""
from __future__ import annotations

import hashlib
import math
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from django.core.cache import cache

from .geocoding import GeoPoint, resolve_location
from .recommender import (
    CheckpointEvaluation,
    RouteSummaryStats,
    assign_segment_miles,
    build_recommendation_reason,
    format_duration_short,
    route_sort_key,
    summarize_route_risk,
)
from .risk_engine import classify_weather
from .routing import (
    RouteOptionData,
    SampledCheckpoint,
    fetch_three_routes,
    sample_route_checkpoints,
)
from .weather import (
    HourlyWeatherSeries,
    build_corridor_grid_points,
    build_heatmap_timeline,
    fetch_origin_timezone,
    fetch_weather_batch,
    interpolate_weather_at,
)


@dataclass(frozen=True, slots=True)
class AnalyzedRoute:
    """Complete route payload ready for API serialization."""

    route_id: str
    name: str
    source: str
    rank: int
    is_recommended: bool
    summary: RouteSummaryStats
    duration_formatted: str
    geometry: list[list[float]]  # GeoJSON [lon, lat] pairs for MapLibre
    checkpoints: list[CheckpointEvaluation]


def _rdp_simplify(coords: list[tuple[float, float]], epsilon: float) -> list[tuple[float, float]]:
    """Simplify polyline coordinates via iterative Ramer-Douglas-Peucker for snappy map rendering."""
    if len(coords) <= 4:
        return coords

    def _perp_dist(pt: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
        dx = b[1] - a[1]
        dy = b[0] - a[0]
        if dx == 0.0 and dy == 0.0:
            return math.hypot(pt[0] - a[0], pt[1] - a[1])
        t = ((pt[0] - a[0]) * dy + (pt[1] - a[1]) * dx) / (dx * dx + dy * dy)
        t = max(0.0, min(1.0, t))
        proj_lat = a[0] + t * dy
        proj_lon = a[1] + t * dx
        return math.hypot(pt[0] - proj_lat, pt[1] - proj_lon)

    keep = [False] * len(coords)
    keep[0] = True
    keep[-1] = True
    stack: list[tuple[int, int]] = [(0, len(coords) - 1)]

    while stack:
        start, end = stack.pop()
        if end <= start + 1:
            continue
        max_d = -1.0
        max_idx = -1
        a, b = coords[start], coords[end]
        for i in range(start + 1, end):
            d = _perp_dist(coords[i], a, b)
            if d > max_d:
                max_d = d
                max_idx = i
        if max_d > epsilon and max_idx != -1:
            keep[max_idx] = True
            stack.append((start, max_idx))
            stack.append((max_idx, end))

    return [pt for pt, flag in zip(coords, keep) if flag]


def _resolve_departure_utc(
    departure_str: str,
    origin_offset_seconds: int,
) -> tuple[datetime, str]:
    """Parse ISO departure string into UTC datetime and origin-local ISO string."""
    clean = departure_str.strip()
    if clean.endswith("Z"):
        clean = clean[:-1] + "+00:00"
    dt = datetime.fromisoformat(clean)
    origin_tz = timezone(timedelta(seconds=origin_offset_seconds))

    if dt.tzinfo is None:
        local_dt = dt.replace(tzinfo=origin_tz)
    else:
        local_dt = dt.astimezone(origin_tz)

    return local_dt.astimezone(timezone.utc), local_dt.isoformat()


def _evaluate_route_at_departure(
    route: RouteOptionData,
    sampled: list[SampledCheckpoint],
    weather_map: dict[tuple[float, float], HourlyWeatherSeries],
    departure_utc: datetime,
    origin_offset_seconds: int,
    load_weight_lb: float,
) -> tuple[list[CheckpointEvaluation], RouteSummaryStats]:
    origin_tz = timezone(timedelta(seconds=origin_offset_seconds))
    segment_miles = assign_segment_miles([cp.mile for cp in sampled], route.total_miles)

    evaluated: list[CheckpointEvaluation] = []
    for cp, seg_mi in zip(sampled, segment_miles):
        eta_utc = departure_utc + timedelta(seconds=cp.elapsed_seconds)
        eta_local = eta_utc.astimezone(origin_tz)
        series = weather_map.get((round(cp.lat, 5), round(cp.lon, 5)))
        wx = interpolate_weather_at(series, eta_utc) if series else interpolate_weather_at(
            HourlyWeatherSeries([], [], [], [], [], []), eta_utc
        )
        classified = classify_weather(
            wind_mph=wx.wind_mph,
            rain_in_hr=wx.rain_in_hr,
            snow_in_hr=wx.snow_in_hr,
            load_weight_lb=load_weight_lb,
        )
        evaluated.append(
            CheckpointEvaluation(
                index=cp.index,
                mile=cp.mile,
                segment_miles=round(seg_mi, 2),
                lat=cp.lat,
                lon=cp.lon,
                eta_iso=eta_local.isoformat(),
                elapsed_seconds=cp.elapsed_seconds,
                wind_mph=classified.wind_mph,
                wind_gusts_mph=round(wx.wind_gusts_mph, 2),
                rain_in_hr=classified.rain_in_hr,
                snow_in_hr=classified.snow_in_hr,
                temperature_f=wx.temperature_f,
                base_risk=classified.base_risk,
                overall_risk=classified.overall_risk,
                load_escalated=classified.load_escalated,
                escalation_reason=classified.escalation_reason,
                dominant_factors=classified.dominant_factors,
                forecast_capped=wx.forecast_capped,
            )
        )

    stats = summarize_route_risk(evaluated, route.total_miles, route.duration_seconds)
    return evaluated, stats


def _find_safer_departure_tip(
    route: RouteOptionData,
    sampled: list[SampledCheckpoint],
    weather_map: dict[tuple[float, float], HourlyWeatherSeries],
    departure_utc: datetime,
    origin_offset_seconds: int,
    load_weight_lb: float,
    baseline_stats: RouteSummaryStats,
) -> str | None:
    """If chosen departure hits Severe or No Travel, check if delaying 3-24h avoids it."""
    if baseline_stats.no_travel_miles == 0 and baseline_stats.severe_miles == 0:
        return None

    baseline_key = route_sort_key(baseline_stats)
    best_shift: tuple[int, RouteSummaryStats] | None = None

    for shift_h in (3, 6, 12, 18, 24, 36):
        shifted_dep = departure_utc + timedelta(hours=shift_h)
        _, shifted_stats = _evaluate_route_at_departure(
            route,
            sampled,
            weather_map,
            shifted_dep,
            origin_offset_seconds,
            load_weight_lb,
        )
        if route_sort_key(shifted_stats) < baseline_key:
            # Prefer earliest window that drops No Travel / Severe meaningfully
            if (
                shifted_stats.no_travel_miles < baseline_stats.no_travel_miles
                or shifted_stats.severe_miles < baseline_stats.severe_miles
            ):
                best_shift = (shift_h, shifted_stats)
                if shifted_stats.no_travel_miles == 0 and shifted_stats.severe_miles == 0:
                    break

    if not best_shift:
        return None
    shift_h, st = best_shift
    return (
        f"Departure window insight: Delaying departure by +{shift_h}h on {route.name} reduces exposure to "
        f"{st.no_travel_miles:.1f} No Travel mi and {st.severe_miles:.1f} Severe mi."
    )


_INFLIGHT_LOCK = threading.Lock()
_INFLIGHT_ANALYSES: dict[str, Future] = {}


def _run_trip_pipeline(
    origin: GeoPoint,
    destination: GeoPoint,
    departure_time_iso: str,
    load_weight_lb: float,
    sample_interval_miles: int,
) -> dict:
    """Internal uncached trip evaluation pipeline."""
    with ThreadPoolExecutor(max_workers=2) as pool:
        tz_future = pool.submit(fetch_origin_timezone, origin.lat, origin.lon)
        routes_future = pool.submit(
            fetch_three_routes,
            (origin.lat, origin.lon),
            (destination.lat, destination.lon),
            load_weight_lb,
        )
        tz_name, utc_offset_seconds = tz_future.result()
        routes = routes_future.result()

    departure_utc, departure_local_iso = _resolve_departure_utc(
        departure_time_iso, utc_offset_seconds
    )

    sampled_by_route: dict[str, list[SampledCheckpoint]] = {
        r.route_id: sample_route_checkpoints(r, sample_interval_miles) for r in routes
    }

    corridor_grid = build_corridor_grid_points(routes)

    all_coords: list[tuple[float, float]] = []
    for cps in sampled_by_route.values():
        for cp in cps:
            all_coords.append((cp.lat, cp.lon))
    all_coords.extend(corridor_grid)

    now_utc = datetime.now(timezone.utc)
    max_trip_hours = max(r.duration_seconds / 3600.0 for r in routes) if routes else 12.0
    hours_from_now = max(48.0, (departure_utc - now_utc).total_seconds() / 3600.0 + max(48.0, max_trip_hours + 6.0))
    forecast_days = max(4, min(16, math.ceil(hours_from_now / 24.0) + 1))

    weather_map = fetch_weather_batch(all_coords, forecast_days=forecast_days)

    evaluated_bundle: list[tuple[RouteOptionData, list[CheckpointEvaluation], RouteSummaryStats]] = []
    for route in routes:
        sampled = sampled_by_route[route.route_id]
        cps_eval, stats = _evaluate_route_at_departure(
            route,
            sampled,
            weather_map,
            departure_utc,
            utc_offset_seconds,
            load_weight_lb,
        )
        evaluated_bundle.append((route, cps_eval, stats))

    # Rank strictly by safety & travel-time rules
    evaluated_bundle.sort(key=lambda item: route_sort_key(item[2]))

    best_route, _, best_stats = evaluated_bundle[0]
    other_pairs = [(r.name, st) for r, _, st in evaluated_bundle[1:]]
    reason = build_recommendation_reason(best_route.name, best_stats, other_pairs)
    delay_tip = _find_safer_departure_tip(
        best_route,
        sampled_by_route[best_route.route_id],
        weather_map,
        departure_utc,
        utc_offset_seconds,
        load_weight_lb,
        best_stats,
    )

    serialized_routes: list[dict] = []
    for rank_idx, (route, cps_eval, stats) in enumerate(evaluated_bundle, start=1):
        simplified = _rdp_simplify(route.coordinates, epsilon=0.0004)
        geojson_coords = [[round(lon, 5), round(lat, 5)] for lat, lon in simplified]
        serialized_routes.append(
            {
                "route_id": route.route_id,
                "name": route.name,
                "source": route.source,
                "rank": rank_idx,
                "is_recommended": rank_idx == 1,
                "duration_formatted": format_duration_short(stats.duration_seconds),
                "summary": {
                    "total_miles": stats.total_miles,
                    "duration_seconds": stats.duration_seconds,
                    "low_miles": stats.low_miles,
                    "moderate_miles": stats.moderate_miles,
                    "high_miles": stats.high_miles,
                    "severe_miles": stats.severe_miles,
                    "no_travel_miles": stats.no_travel_miles,
                    "average_risk": stats.average_risk,
                    "max_risk": int(stats.max_risk.value),
                    "max_risk_label": stats.max_risk.label,
                    "load_escalated_checkpoints": stats.load_escalated_checkpoints,
                    "forecast_capped_checkpoints": stats.forecast_capped_checkpoints,
                    "travel_advisory": stats.travel_advisory,
                },
                "geometry": geojson_coords,
                "checkpoints": [
                    {
                        "index": cp.index,
                        "mile": cp.mile,
                        "segment_miles": cp.segment_miles,
                        "lat": cp.lat,
                        "lon": cp.lon,
                        "eta_iso": cp.eta_iso,
                        "elapsed_seconds": cp.elapsed_seconds,
                        "wind_mph": cp.wind_mph,
                        "wind_gusts_mph": cp.wind_gusts_mph,
                        "rain_in_hr": cp.rain_in_hr,
                        "snow_in_hr": cp.snow_in_hr,
                        "temperature_f": cp.temperature_f,
                        "base_risk": int(cp.base_risk.value),
                        "base_risk_label": cp.base_risk.label,
                        "overall_risk": int(cp.overall_risk.value),
                        "overall_risk_label": cp.overall_risk.label,
                        "overall_risk_slug": cp.overall_risk.slug,
                        "load_escalated": cp.load_escalated,
                        "escalation_reason": cp.escalation_reason,
                        "dominant_factors": list(cp.dominant_factors),
                        "forecast_capped": cp.forecast_capped,
                    }
                    for cp in cps_eval
                ],
            }
        )

    heatmap_timeline = build_heatmap_timeline(
        grid_points=corridor_grid,
        weather_map=weather_map,
        anchor_utc=departure_utc,
        load_weight_lb=load_weight_lb,
        hours=48,
    )

    return {
        "trip": {
            "origin": {
                "label": origin.label,
                "lat": origin.lat,
                "lon": origin.lon,
            },
            "destination": {
                "label": destination.label,
                "lat": destination.lat,
                "lon": destination.lon,
            },
            "departure_local_iso": departure_local_iso,
            "departure_utc_iso": departure_utc.isoformat().replace("+00:00", "Z"),
            "origin_timezone": tz_name,
            "origin_utc_offset_seconds": utc_offset_seconds,
            "load_weight_lb": load_weight_lb,
            "sample_interval_miles": sample_interval_miles,
        },
        "recommendation": {
            "recommended_route_id": best_route.route_id,
            "recommended_route_name": best_route.name,
            "reason": reason,
            "departure_tip": delay_tip,
            "has_no_travel_warning": best_stats.no_travel_miles > 0,
            "has_forecast_cap_warning": any(
                st.forecast_capped_checkpoints > 0 for _, _, st in evaluated_bundle
            ),
        },
        "routes": serialized_routes,
        "heatmap": heatmap_timeline,
    }


def analyze_trip(
    origin_input: str | GeoPoint,
    destination_input: str | GeoPoint,
    departure_time_iso: str,
    load_weight_lb: float,
    sample_interval_miles: int,
) -> dict:
    """Execute Weather-Aware Truck Routing pipeline with response caching and singleflight coalescing."""
    # Resolve origin & destination in parallel when free-text strings are supplied
    if not isinstance(origin_input, GeoPoint) and not isinstance(destination_input, GeoPoint):
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_orig = pool.submit(resolve_location, origin_input)
            f_dest = pool.submit(resolve_location, destination_input)
            origin = f_orig.result()
            destination = f_dest.result()
    else:
        origin = origin_input if isinstance(origin_input, GeoPoint) else resolve_location(origin_input)
        destination = destination_input if isinstance(destination_input, GeoPoint) else resolve_location(destination_input)

    raw_key = (
        f"{origin.lat:.4f},{origin.lon:.4f}->{destination.lat:.4f},{destination.lon:.4f}:"
        f"{departure_time_iso.strip()}:{round(load_weight_lb, 1)}:{sample_interval_miles}"
    )
    cache_key = "trip_res:" + hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:24]
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    # Singleflight coalescing: concurrent identical requests share one upstream execution
    with _INFLIGHT_LOCK:
        existing_fut = _INFLIGHT_ANALYSES.get(cache_key)
        if existing_fut is None:
            owner = True
            fut: Future = Future()
            _INFLIGHT_ANALYSES[cache_key] = fut
        else:
            owner = False
            fut = existing_fut

    if not owner:
        return fut.result()

    try:
        result = _run_trip_pipeline(
            origin=origin,
            destination=destination,
            departure_time_iso=departure_time_iso,
            load_weight_lb=load_weight_lb,
            sample_interval_miles=sample_interval_miles,
        )
        cache.set(cache_key, result, timeout=60 * 10)
        fut.set_result(result)
        return result
    except BaseException as exc:
        fut.set_exception(exc)
        raise
    finally:
        with _INFLIGHT_LOCK:
            _INFLIGHT_ANALYSES.pop(cache_key, None)
