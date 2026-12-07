"""Open-Meteo weather fetching, temporal interpolation, and 0-48h corridor grid."""
from __future__ import annotations

import hashlib
import logging
import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.core.cache import cache

from .http_client import get_http_session
from .risk_engine import classify_weather
from .routing import RouteOptionData, haversine_miles

logger = logging.getLogger(__name__)

_BATCH_CHUNK_SIZE = 45
_MAX_CORRIDOR_POINTS = 120
_WEATHER_BUCKET_DEG = 0.06  # ~4 miles; aligns with NWP grid resolution for shared checkpoint/corridor queries


@dataclass(frozen=True, slots=True)
class HourlyWeatherSeries:
    """UTC-aligned hourly weather forecast arrays for a single coordinate."""

    epoch_hours: list[int]  # Unix epoch hours (UTC)
    wind_mph: list[float]
    wind_gusts_mph: list[float]
    rain_in_hr: list[float]
    snow_in_hr: list[float]
    temperature_f: list[float]


@dataclass(frozen=True, slots=True)
class InterpolatedWeather:
    """Weather interpolated smoothly at an arbitrary UTC timestamp."""

    wind_mph: float
    wind_gusts_mph: float
    rain_in_hr: float
    snow_in_hr: float
    temperature_f: float | None
    forecast_capped: bool = False


class WeatherServiceError(Exception):
    """Raised when weather forecast cannot be fetched."""


def fetch_origin_timezone(lat: float, lon: float) -> tuple[str, int]:
    """Fetch IANA timezone name and UTC offset seconds for the origin coordinate."""
    key = f"tz:{lat:.2f}:{lon:.2f}"
    cached = cache.get(key)
    if cached is not None:
        return cached

    try:
        resp = get_http_session().get(
            f"{settings.OPEN_METEO_BASE_URL}/v1/forecast",
            params={
                "latitude": round(lat, 4),
                "longitude": round(lon, 4),
                "current": "temperature_2m",
                "timezone": "auto",
                "forecast_days": 1,
            },
            timeout=settings.EXTERNAL_HTTP_TIMEOUT_SECONDS,
        )
        resp.raise_for_status()
        data = resp.json()
        result = (
            str(data.get("timezone") or "UTC"),
            int(data.get("utc_offset_seconds") or 0),
        )
        cache.set(key, result, timeout=60 * 60 * 24)
        return result
    except Exception as exc:
        logger.warning("Origin timezone lookup failed, defaulting to UTC: %s", exc)
        return ("UTC", 0)


def _parse_utc_epoch_hours(time_strings: list[str]) -> list[int]:
    epochs: list[int] = []
    for ts in time_strings:
        dt = datetime.fromisoformat(ts).replace(tzinfo=timezone.utc)
        epochs.append(int(dt.timestamp() // 3600))
    return epochs


def _safe_float(val: object, default: float = 0.0) -> float:
    if val is None:
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _parse_single_open_meteo_item(item: dict) -> HourlyWeatherSeries:
    hourly = item.get("hourly") or {}
    epochs = _parse_utc_epoch_hours(hourly.get("time") or [])
    n = len(epochs)
    winds = [_safe_float(v) for v in (hourly.get("wind_speed_10m") or [0.0] * n)]
    gusts = [_safe_float(v) for v in (hourly.get("wind_gusts_10m") or winds)]
    rains = [_safe_float(v) for v in (hourly.get("rain") or [0.0] * n)]
    showers = [_safe_float(v) for v in (hourly.get("showers") or [0.0] * n)]
    snows = [_safe_float(v) for v in (hourly.get("snowfall") or [0.0] * n)]
    temps = [_safe_float(v, 50.0) for v in (hourly.get("temperature_2m") or [50.0] * n)]

    # Open-Meteo splits liquid rain into stratiform `rain` + convective `showers`
    total_rain = [round(r + s, 3) for r, s in zip(rains, showers)]
    return HourlyWeatherSeries(
        epoch_hours=epochs,
        wind_mph=winds,
        wind_gusts_mph=gusts,
        rain_in_hr=total_rain,
        snow_in_hr=snows,
        temperature_f=temps,
    )


def _fetch_open_meteo_chunk(
    coords: list[tuple[float, float]],
    forecast_days: int,
) -> list[HourlyWeatherSeries]:
    lats = ",".join(f"{lat:.4f}" for lat, _ in coords)
    lons = ",".join(f"{lon:.4f}" for _, lon in coords)
    params = {
        "latitude": lats,
        "longitude": lons,
        "hourly": "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall,temperature_2m",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "temperature_unit": "fahrenheit",
        "timezone": "UTC",
        "forecast_days": forecast_days,
    }
    resp = get_http_session().get(
        f"{settings.OPEN_METEO_BASE_URL}/v1/forecast",
        params=params,
        timeout=(6.0, max(22.0, settings.EXTERNAL_HTTP_TIMEOUT_SECONDS)),
    )
    resp.raise_for_status()
    payload = resp.json()
    items = payload if isinstance(payload, list) else [payload]
    return [_parse_single_open_meteo_item(item) for item in items]


def fetch_weather_batch(
    coords: list[tuple[float, float]],
    forecast_days: int = 7,
) -> dict[tuple[float, float], HourlyWeatherSeries]:
    """Fetch hourly weather series for a list of coordinates using batching + caching."""
    if not coords:
        return {}

    forecast_days = max(3, min(16, forecast_days))
    result: dict[tuple[float, float], HourlyWeatherSeries] = {}
    missing: list[tuple[float, float]] = []

    for lat, lon in coords:
        # Round to ~0.04 deg (~2.5 miles) for effective cache sharing across nearby checkpoints/routes
        r_key = (round(lat, 5), round(lon, 5))
        c_key = f"wx:{lat:.2f}:{lon:.2f}:{forecast_days}"
        cached = cache.get(c_key)
        if cached is not None:
            result[r_key] = cached
        else:
            missing.append(r_key)

    # Deduplicate missing points by ~0.06 deg (~4.2 mi) rounding before hitting Open-Meteo
    def _quantize_bucket(pt: tuple[float, float]) -> tuple[float, float]:
        return (
            round(round(pt[0] / _WEATHER_BUCKET_DEG) * _WEATHER_BUCKET_DEG, 4),
            round(round(pt[1] / _WEATHER_BUCKET_DEG) * _WEATHER_BUCKET_DEG, 4),
        )

    unique_buckets: dict[tuple[float, float], tuple[float, float]] = {}
    for pt in missing:
        bucket = _quantize_bucket(pt)
        unique_buckets.setdefault(bucket, pt)

    fetch_list = list(unique_buckets.keys())
    if fetch_list:
        chunks = [
            fetch_list[i : i + _BATCH_CHUNK_SIZE]
            for i in range(0, len(fetch_list), _BATCH_CHUNK_SIZE)
        ]
        try:
            with ThreadPoolExecutor(max_workers=min(3, len(chunks))) as pool:
                chunk_results = list(
                    pool.map(lambda c: _fetch_open_meteo_chunk(c, forecast_days), chunks)
                )
        except Exception as exc:
            raise WeatherServiceError(f"Weather forecast provider failed: {exc}") from exc

        bucket_series: dict[tuple[float, float], HourlyWeatherSeries] = {}
        for chunk_coords, series_list in zip(chunks, chunk_results):
            for bucket, series in zip(chunk_coords, series_list):
                bucket_series[bucket] = series
                cache.set(f"wx:{bucket[0]:.2f}:{bucket[1]:.2f}:{forecast_days}", series, timeout=60 * 15)

        for pt in missing:
            bucket = _quantize_bucket(pt)
            series = bucket_series[bucket]
            result[pt] = series
            cache.set(f"wx:{pt[0]:.2f}:{pt[1]:.2f}:{forecast_days}", series, timeout=60 * 15)

    return result


def interpolate_weather_at(
    series: HourlyWeatherSeries,
    target_utc: datetime,
) -> InterpolatedWeather:
    """Linearly interpolate weather metrics at `target_utc` between hourly steps."""
    epochs = series.epoch_hours
    if not epochs:
        return InterpolatedWeather(0.0, 0.0, 0.0, 0.0, None, forecast_capped=True)

    target_hour_float = target_utc.astimezone(timezone.utc).timestamp() / 3600.0
    if target_hour_float <= epochs[0]:
        return InterpolatedWeather(
            wind_mph=round(series.wind_mph[0], 2),
            wind_gusts_mph=round(series.wind_gusts_mph[0], 2),
            rain_in_hr=round(series.rain_in_hr[0], 3),
            snow_in_hr=round(series.snow_in_hr[0], 3),
            temperature_f=round(series.temperature_f[0], 1),
            forecast_capped=target_hour_float < epochs[0] - 1.0,
        )
    if target_hour_float >= epochs[-1]:
        return InterpolatedWeather(
            wind_mph=round(series.wind_mph[-1], 2),
            wind_gusts_mph=round(series.wind_gusts_mph[-1], 2),
            rain_in_hr=round(series.rain_in_hr[-1], 3),
            snow_in_hr=round(series.snow_in_hr[-1], 3),
            temperature_f=round(series.temperature_f[-1], 1),
            forecast_capped=target_hour_float > epochs[-1] + 1.0,
        )

    # Locate enclosing integer hours using O(1) offset since epochs are hourly contiguous
    idx = int(target_hour_float - epochs[0])
    idx = max(0, min(len(epochs) - 2, idx))
    while idx < len(epochs) - 2 and epochs[idx + 1] < target_hour_float:
        idx += 1
    while idx > 0 and epochs[idx] > target_hour_float:
        idx -= 1

    e0, e1 = epochs[idx], epochs[idx + 1]
    frac = (target_hour_float - e0) / max(1, e1 - e0)
    frac = max(0.0, min(1.0, frac))

    def _lerp(arr: list[float]) -> float:
        return arr[idx] + frac * (arr[idx + 1] - arr[idx])

    return InterpolatedWeather(
        wind_mph=round(_lerp(series.wind_mph), 2),
        wind_gusts_mph=round(_lerp(series.wind_gusts_mph), 2),
        rain_in_hr=round(_lerp(series.rain_in_hr), 3),
        snow_in_hr=round(_lerp(series.snow_in_hr), 3),
        temperature_f=round(_lerp(series.temperature_f), 1),
        forecast_capped=False,
    )


def build_corridor_grid_points(routes: list[RouteOptionData]) -> list[tuple[float, float]]:
    """Build a buffered spatial grid wrapping all 3 route corridors for heatmap rendering."""
    if not routes:
        return []

    max_miles = max(r.total_miles for r in routes)
    # Adaptive longitudinal spacing so total grid stays ~80-120 points for fast API + 60fps UI
    along_step_miles = max(12.0, min(45.0, max_miles / 20.0))
    lateral_deg = max(0.18, min(0.45, max_miles / 1400.0))

    raw_points: list[tuple[float, float]] = []
    for route in routes:
        coords = route.coordinates
        cum_m = route.cum_miles
        if len(coords) < 2:
            continue
        target = 0.0
        idx = 0
        while target <= route.total_miles + 1e-6:
            while idx < len(cum_m) - 2 and cum_m[idx + 1] < target:
                idx += 1
            lat0, lon0 = coords[idx]
            lat1, lon1 = coords[min(idx + 1, len(coords) - 1)]
            m0, m1 = cum_m[idx], cum_m[min(idx + 1, len(cum_m) - 1)]
            frac = (target - m0) / max(m1 - m0, 1e-6) if m1 > m0 else 0.0
            frac = max(0.0, min(1.0, frac))
            lat = lat0 + frac * (lat1 - lat0)
            lon = lon0 + frac * (lon1 - lon0)

            raw_points.append((lat, lon))
            # Add perpendicular left/right corridor flank points so heatmap covers a true corridor ribbon
            cos_lat = max(0.25, math.cos(math.radians(lat)))
            dx = (lon1 - lon0) * cos_lat
            dy = lat1 - lat0
            norm = math.hypot(dx, dy)
            if norm > 1e-6:
                px = (-dy / norm) * lateral_deg / cos_lat
                py = (dx / norm) * lateral_deg
                raw_points.append((lat + py, lon + px))
                raw_points.append((lat - py, lon - px))

            if target >= route.total_miles:
                break
            target = min(route.total_miles, target + along_step_miles)
            if abs(target - route.total_miles) < 1.0:
                target = route.total_miles

    # Quantize & deduplicate spatially while keeping points under _MAX_CORRIDOR_POINTS
    deduped: list[tuple[float, float]] = []
    seen: set[tuple[int, int]] = set()
    cell_deg = max(0.15, min(0.35, max_miles / 2200.0))
    for lat, lon in raw_points:
        cell = (round(lat / cell_deg), round(lon / cell_deg))
        if cell not in seen:
            seen.add(cell)
            deduped.append((round(lat, 4), round(lon, 4)))

    if len(deduped) > _MAX_CORRIDOR_POINTS:
        step = len(deduped) / _MAX_CORRIDOR_POINTS
        deduped = [deduped[int(i * step)] for i in range(_MAX_CORRIDOR_POINTS)]

    return deduped


def build_heatmap_timeline(
    grid_points: list[tuple[float, float]],
    weather_map: dict[tuple[float, float], HourlyWeatherSeries],
    anchor_utc: datetime,
    load_weight_lb: float,
    hours: int = 48,
) -> dict:
    """Precompute 0..48h weather heatmap frames so frontend scrubbing runs locally at 60fps."""
    # Snap anchor to top of hour in UTC
    anchor_hour = anchor_utc.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    ordered_pts = [(round(lat, 5), round(lon, 5)) for lat, lon in grid_points]

    timestamps_iso: list[str] = []
    # frames[h] = list of [risk_intensity, wind_mph, rain_in_hr, snow_in_hr, risk_level] per point
    frames: list[list[list[float]]] = []

    for h in range(hours + 1):
        t_utc = anchor_hour + timedelta(hours=h)
        timestamps_iso.append(t_utc.isoformat().replace("+00:00", "Z"))
        frame_rows: list[list[float]] = []
        for pt in ordered_pts:
            series = weather_map.get(pt)
            wx = interpolate_weather_at(series, t_utc) if series else InterpolatedWeather(0, 0, 0, 0, None, True)
            classified = classify_weather(
                wind_mph=wx.wind_mph,
                rain_in_hr=wx.rain_in_hr,
                snow_in_hr=wx.snow_in_hr,
                load_weight_lb=load_weight_lb,
            )
            frame_rows.append(
                [
                    classified.heatmap_intensity,
                    round(wx.wind_mph, 1),
                    round(wx.rain_in_hr, 2),
                    round(wx.snow_in_hr, 2),
                    int(classified.overall_risk.value),
                ]
            )
        frames.append(frame_rows)

    return {
        "anchor_utc": anchor_hour.isoformat().replace("+00:00", "Z"),
        "hours": hours,
        "points": [[lat, lon] for lat, lon in ordered_pts],
        "timestamps_utc": timestamps_iso,
        "frames": frames,
    }
