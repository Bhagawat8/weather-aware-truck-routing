"""DRF serializers for validating trip routing & geocoding inputs."""
from __future__ import annotations

from rest_framework import serializers


class LocationPointSerializer(serializers.Serializer):
    """Explicit pre-geocoded coordinate selection from autocomplete."""

    label = serializers.CharField(max_length=255)
    lat = serializers.FloatField(min_value=-90.0, max_value=90.0)
    lon = serializers.FloatField(min_value=-180.0, max_value=180.0)


class AnalyzeRoutesRequestSerializer(serializers.Serializer):
    """Input validation for POST /api/analyze-routes/."""

    origin = serializers.CharField(max_length=255, required=False, allow_blank=True)
    destination = serializers.CharField(max_length=255, required=False, allow_blank=True)
    origin_point = LocationPointSerializer(required=False)
    destination_point = LocationPointSerializer(required=False)
    departure_time = serializers.CharField(max_length=64)
    load_weight_lb = serializers.FloatField(min_value=0.0, max_value=200_000.0)
    sample_interval_miles = serializers.ChoiceField(choices=[10, 25, 50], default=25)

    def validate(self, attrs: dict) -> dict:
        if not attrs.get("origin_point") and not (attrs.get("origin") or "").strip():
            raise serializers.ValidationError({"origin": "Origin address or city is required."})
        if not attrs.get("destination_point") and not (attrs.get("destination") or "").strip():
            raise serializers.ValidationError({"destination": "Destination address or city is required."})
        return attrs
