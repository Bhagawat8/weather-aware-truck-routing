"""URL routes for routing_app."""
from django.urls import path

from .views import AnalyzeRoutesView, GeocodeSearchView, HealthCheckView, PresetCorridorsView

urlpatterns = [
    path("health/", HealthCheckView.as_view(), name="health-check"),
    path("presets/", PresetCorridorsView.as_view(), name="preset-corridors"),
    path("geocode/", GeocodeSearchView.as_view(), name="geocode-search"),
    path("analyze-routes/", AnalyzeRoutesView.as_view(), name="analyze-routes"),
]
