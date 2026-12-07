"""REST API views and optional SPA serving for Weather-Aware Truck Routing."""
from __future__ import annotations

import logging
import mimetypes
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404, HttpRequest, HttpResponse, JsonResponse
from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

# Ensure modern JS/CSS MIME types on Windows regardless of host registry settings
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")

from .models import TripQueryLog
from .serializers import AnalyzeRoutesRequestSerializer
from .services.geocoding import GeocodingError, GeoPoint, search_locations
from .services.routing import RoutingError
from .services.trip_analyzer import analyze_trip
from .services.weather import WeatherServiceError

logger = logging.getLogger(__name__)

_PRESET_CORRIDORS = [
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


class HealthCheckView(APIView):
    """Lightweight liveness probe for Render/Docker health checks."""

    def get(self, request: Request) -> Response:
        return Response({"status": "ok", "service": "spotter-weather-truck-routing"})


class PresetCorridorsView(APIView):
    """Returns curated North American freight corridors for one-click exploration."""

    def get(self, request: Request) -> Response:
        return Response({"presets": _PRESET_CORRIDORS})


class GeocodeSearchView(APIView):
    """GET /api/geocode/?q=... -> returns up to 6 matching locations."""

    def get(self, request: Request) -> Response:
        query = (request.query_params.get("q") or "").strip()
        if len(query) < 2:
            return Response({"results": []})
        results = search_locations(query, limit=6)
        return Response(
            {
                "results": [
                    {
                        "label": pt.label,
                        "lat": pt.lat,
                        "lon": pt.lon,
                        "subtitle": pt.subtitle,
                    }
                    for pt in results
                ]
            }
        )


class AnalyzeRoutesView(APIView):
    """POST /api/analyze-routes/ -> generates 3 routes, weather risk, recommendation, and 0-48h heatmap."""

    def post(self, request: Request) -> Response:
        serializer = AnalyzeRoutesRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        origin_input: str | GeoPoint
        if data.get("origin_point"):
            op = data["origin_point"]
            origin_input = GeoPoint(label=op["label"], lat=op["lat"], lon=op["lon"])
        else:
            origin_input = data["origin"]

        dest_input: str | GeoPoint
        if data.get("destination_point"):
            dp = data["destination_point"]
            dest_input = GeoPoint(label=dp["label"], lat=dp["lat"], lon=dp["lon"])
        else:
            dest_input = data["destination"]

        try:
            result = analyze_trip(
                origin_input=origin_input,
                destination_input=dest_input,
                departure_time_iso=data["departure_time"],
                load_weight_lb=float(data["load_weight_lb"]),
                sample_interval_miles=int(data["sample_interval_miles"]),
            )
        except GeocodingError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except RoutingError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)
        except WeatherServiceError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except ValueError as exc:
            return Response({"detail": f"Invalid departure time format: {exc}"}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            logger.exception("Unexpected error during route analysis: %s", exc)
            return Response(
                {"detail": "Failed to analyze weather-aware routes. Please try again."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        # Best-effort audit log; never block route response if DB unavailable
        try:
            top_route = result["routes"][0]
            TripQueryLog.objects.create(
                origin_label=result["trip"]["origin"]["label"],
                destination_label=result["trip"]["destination"]["label"],
                load_weight_lb=result["trip"]["load_weight_lb"],
                sample_interval_miles=result["trip"]["sample_interval_miles"],
                recommended_route_name=top_route["name"],
                recommended_advisory=top_route["summary"]["travel_advisory"],
            )
        except Exception as exc:
            logger.debug("TripQueryLog write skipped: %s", exc)

        return Response(result, status=status.HTTP_200_OK)


def serve_frontend_asset(request: HttpRequest, asset_path: str) -> HttpResponse:
    """Serve built Vite assets when frontend/dist exists (single-server local/prod mode)."""
    dist_assets = (Path(settings.FRONTEND_DIST_DIR) / "assets").resolve()
    target = (dist_assets / asset_path).resolve()
    if not str(target).startswith(str(dist_assets)) or not target.is_file():
        raise Http404("Asset not found")
    content_type, _ = mimetypes.guess_type(str(target))
    return FileResponse(target.open("rb"), content_type=content_type or "application/octet-stream")


def serve_root_or_spa(request: HttpRequest) -> HttpResponse:
    """Serve built React SPA at '/' when available, otherwise return JSON API metadata."""
    index_file = Path(settings.FRONTEND_DIST_DIR) / "index.html"
    if index_file.is_file():
        return HttpResponse(index_file.read_text(encoding="utf-8"), content_type="text/html; charset=utf-8")
    return JsonResponse(
        {
            "service": "SpotterRoute Weather-Aware Truck Routing API",
            "status": "ok",
            "endpoints": {
                "health": "/api/health/",
                "presets": "/api/presets/",
                "geocode": "/api/geocode/?q=Denver",
                "analyze_routes": "/api/analyze-routes/",
            },
            "note": "Build the frontend (`cd frontend && npm run build`) to serve the UI at '/', or run Vite dev server at http://localhost:5173.",
        }
    )
