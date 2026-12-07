"""Geocoding service backed by Photon (primary) and Nominatim (fallback)."""
from __future__ import annotations

import hashlib
import logging
import re
from dataclasses import dataclass

from django.conf import settings
from django.core.cache import cache

from .http_client import get_http_session

logger = logging.getLogger(__name__)

_COORD_RE = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")


@dataclass(frozen=True, slots=True)
class GeoPoint:
    """Resolved geographic location."""

    label: str
    lat: float
    lon: float
    subtitle: str = ""
    country_code: str = ""


class GeocodingError(Exception):
    """Raised when a query cannot be resolved to coordinates."""


def _cache_key(prefix: str, value: str) -> str:
    digest = hashlib.sha256(value.strip().lower().encode("utf-8")).hexdigest()[:24]
    return f"geo:{prefix}:{digest}"


def _format_photon_feature(props: dict) -> tuple[str, str]:
    name = props.get("name") or ""
    city = props.get("city") or props.get("town") or props.get("village") or ""
    state = props.get("state") or ""
    country = props.get("country") or ""

    primary = name or city or state or country or "Unknown location"
    parts: list[str] = []
    for p in (city if city != primary else "", state, country):
        if p and p not in parts:
            parts.append(p)
    subtitle = ", ".join(parts)
    full_label = f"{primary}, {subtitle}" if subtitle else primary
    return full_label, subtitle


def _search_photon(query: str, limit: int) -> list[GeoPoint]:
    url = f"{settings.PHOTON_BASE_URL}/api/"
    params = {
        "q": query,
        "limit": limit,
        "lang": "en",
        # Bias lightly toward contiguous US center (trucking corridors), global results still returned
        "lat": 39.8283,
        "lon": -98.5795,
    }
    resp = get_http_session().get(
        url,
        params=params,
        timeout=settings.EXTERNAL_HTTP_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    data = resp.json()
    results: list[GeoPoint] = []
    seen_labels: set[str] = set()

    for feat in data.get("features", []):
        coords = feat.get("geometry", {}).get("coordinates", [])
        if len(coords) < 2:
            continue
        lon, lat = float(coords[0]), float(coords[1])
        props = feat.get("properties", {})
        label, subtitle = _format_photon_feature(props)
        dedup_key = f"{label.lower()}:{round(lat, 2)}:{round(lon, 2)}"
        if dedup_key in seen_labels:
            continue
        seen_labels.add(dedup_key)
        results.append(
            GeoPoint(
                label=label,
                lat=round(lat, 6),
                lon=round(lon, 6),
                subtitle=subtitle,
                country_code=(props.get("countrycode") or "").upper(),
            )
        )
    return results


def _search_nominatim(query: str, limit: int) -> list[GeoPoint]:
    url = f"{settings.NOMINATIM_BASE_URL}/search"
    params = {
        "q": query,
        "format": "jsonv2",
        "addressdetails": 1,
        "limit": limit,
    }
    resp = get_http_session().get(
        url,
        params=params,
        timeout=settings.EXTERNAL_HTTP_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    items = resp.json()
    results: list[GeoPoint] = []
    for item in items:
        lat = float(item["lat"])
        lon = float(item["lon"])
        display = item.get("display_name", f"{lat:.4f}, {lon:.4f}")
        parts = [p.strip() for p in display.split(",") if p.strip()]
        short_label = ", ".join(parts[:3]) if len(parts) >= 3 else display
        addr = item.get("address", {})
        results.append(
            GeoPoint(
                label=short_label,
                lat=round(lat, 6),
                lon=round(lon, 6),
                subtitle=", ".join(parts[1:3]) if len(parts) > 1 else "",
                country_code=(addr.get("country_code") or "").upper(),
            )
        )
    return results


def search_locations(query: str, limit: int = 6) -> list[GeoPoint]:
    """Autocomplete / search for places matching a query string."""
    clean = query.strip()
    if len(clean) < 2:
        return []

    coord_match = _COORD_RE.match(clean)
    if coord_match:
        lat = float(coord_match.group(1))
        lon = float(coord_match.group(2))
        if -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0:
            return [GeoPoint(label=f"{lat:.4f}, {lon:.4f}", lat=lat, lon=lon, subtitle="Coordinates")]

    key = _cache_key("search", f"{clean}:{limit}")
    cached = cache.get(key)
    if cached is not None:
        return cached

    results: list[GeoPoint] = []
    try:
        results = _search_photon(clean, limit)
    except Exception as exc:
        logger.warning("Photon geocoding failed for %r: %s", clean, exc)

    if not results:
        try:
            results = _search_nominatim(clean, limit)
        except Exception as exc:
            logger.warning("Nominatim geocoding failed for %r: %s", clean, exc)

    if results:
        cache.set(key, results, timeout=60 * 60 * 24)
    return results


def resolve_location(query: str) -> GeoPoint:
    """Resolve a free-text address/city or 'lat, lon' into a single GeoPoint."""
    results = search_locations(query, limit=5)
    if not results:
        raise GeocodingError(f"Could not find location: '{query}'. Please pick a valid city or address.")
    # Prefer US result on exact ties if available, otherwise top match
    for pt in results:
        if pt.country_code == "US":
            return pt
    return results[0]
