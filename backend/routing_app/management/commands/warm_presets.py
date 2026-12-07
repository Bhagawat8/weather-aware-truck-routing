"""Pre-warm route and weather caches for quick-pick freight corridors."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from django.core.management.base import BaseCommand

from routing_app.presets import PRESET_CORRIDORS
from routing_app.services.geocoding import GeoPoint
from routing_app.services.trip_analyzer import analyze_trip


class Command(BaseCommand):
    help = "Pre-warm route and weather caches for built-in preset corridors."

    def handle(self, *args, **options) -> None:
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        dep_iso = (now + timedelta(hours=1)).isoformat()

        for preset in PRESET_CORRIDORS:
            orig = GeoPoint(**preset["origin"])
            dest = GeoPoint(**preset["destination"])
            try:
                res = analyze_trip(
                    origin_input=orig,
                    destination_input=dest,
                    departure_time_iso=dep_iso,
                    load_weight_lb=float(preset["default_load_lb"]),
                    sample_interval_miles=25,
                )
                self.stdout.write(
                    self.style.SUCCESS(
                        f"Warmed {preset['title']}: {len(res['routes'])} routes"
                    )
                )
            except Exception as exc:
                self.stdout.write(
                    self.style.WARNING(f"Skipped {preset['title']}: {exc}")
                )
