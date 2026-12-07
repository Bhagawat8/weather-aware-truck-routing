"""Shared preset North American truck corridors."""
from __future__ import annotations

PRESET_CORRIDORS = [
    {
        "id": "den-chi",
        "title": "Plains Wind Corridor",
        "subtitle": "Denver, CO -> Chicago, IL (Heavy Crosswinds)",
        "origin": {"label": "Denver, Colorado, United States", "lat": 39.7392, "lon": -104.9903},
        "destination": {"label": "Chicago, Illinois, United States", "lat": 41.8781, "lon": -87.6298},
        "default_load_lb": 42000,
    },
    {
        "id": "buf-cle",
        "title": "Great Lakes Snow Belt",
        "subtitle": "Buffalo, NY -> Cleveland, OH (Lake-Effect Weather)",
        "origin": {"label": "Buffalo, New York, United States", "lat": 42.8864, "lon": -78.8784},
        "destination": {"label": "Cleveland, Ohio, United States", "lat": 41.4993, "lon": -81.6944},
        "default_load_lb": 35000,
    },
    {
        "id": "sea-slc",
        "title": "Mountain Pass Run",
        "subtitle": "Seattle, WA -> Salt Lake City, UT (Cascades & Rockies)",
        "origin": {"label": "Seattle, Washington, United States", "lat": 47.6062, "lon": -122.3321},
        "destination": {"label": "Salt Lake City, Utah, United States", "lat": 40.7608, "lon": -111.8910},
        "default_load_lb": 44000,
    },
    {
        "id": "dal-atl",
        "title": "Southern Storm Corridor",
        "subtitle": "Dallas, TX -> Atlanta, GA (Gulf Moisture & Storms)",
        "origin": {"label": "Dallas, Texas, United States", "lat": 32.7767, "lon": -96.7970},
        "destination": {"label": "Atlanta, Georgia, United States", "lat": 33.7490, "lon": -84.3880},
        "default_load_lb": 28000,
    },
]
