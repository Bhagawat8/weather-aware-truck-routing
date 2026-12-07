"""Optional persistence model for recent trip analyses."""
from django.db import models


class TripQueryLog(models.Model):
    """Stores recent evaluated trip parameters and summary for auditability."""

    origin_label = models.CharField(max_length=255)
    destination_label = models.CharField(max_length=255)
    load_weight_lb = models.FloatField()
    sample_interval_miles = models.PositiveSmallIntegerField()
    recommended_route_name = models.CharField(max_length=255)
    recommended_advisory = models.CharField(max_length=32)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.origin_label} -> {self.destination_label} ({self.load_weight_lb:,.0f} lb)"
