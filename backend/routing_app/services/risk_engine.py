"""Deterministic weather & load-weight risk classification engine.

Implements the exact Weather-Aware Truck Routing thresholds:
- Wind (mph):      <25 Low | 25-34 Moderate | 35-44 High | 45-54 Severe | >=55 No Travel
- Rain (in/hr):    <0.10 Low | 0.10-0.25 Moderate | 0.25-0.50 High | 0.50-1.00 Severe | >1.00 No Travel
- Snow (in/hr):    <0.5 Low | 0.5-1.0 Moderate | 1.0-2.0 High | 2.0-3.0 Severe | >3.0 No Travel
- Load weight rules:
    - >=55 mph -> No Travel for any load
    - 45-54 mph + >30,000 lb -> No Travel
    - 35-44 mph + >40,000 lb -> Severe
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum


class RiskLevel(IntEnum):
    """Ordered checkpoint risk severity tiers."""

    LOW = 1
    MODERATE = 2
    HIGH = 3
    SEVERE = 4
    NO_TRAVEL = 5

    @property
    def label(self) -> str:
        return _RISK_LABELS[self]

    @property
    def slug(self) -> str:
        return _RISK_SLUGS[self]


_RISK_LABELS: dict[RiskLevel, str] = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No Travel",
}

_RISK_SLUGS: dict[RiskLevel, str] = {
    RiskLevel.LOW: "low",
    RiskLevel.MODERATE: "moderate",
    RiskLevel.HIGH: "high",
    RiskLevel.SEVERE: "severe",
    RiskLevel.NO_TRAVEL: "no_travel",
}


@dataclass(frozen=True, slots=True)
class WeatherClassification:
    """Detailed breakdown of weather risk at a single point in space and time."""

    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float
    load_weight_lb: float
    wind_base_risk: RiskLevel
    wind_risk: RiskLevel
    rain_risk: RiskLevel
    snow_risk: RiskLevel
    base_risk: RiskLevel
    overall_risk: RiskLevel
    load_escalated: bool
    escalation_reason: str | None
    dominant_factors: tuple[str, ...]
    heatmap_intensity: float


def classify_wind_base(wind_mph: float) -> RiskLevel:
    """Classify sustained wind speed (mph) before load-weight escalation."""
    w = max(0.0, float(wind_mph))
    if w >= 55.0:
        return RiskLevel.NO_TRAVEL
    if w >= 45.0:
        return RiskLevel.SEVERE
    if w >= 35.0:
        return RiskLevel.HIGH
    if w >= 25.0:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def apply_load_weight_rule(
    wind_mph: float,
    load_weight_lb: float,
) -> tuple[RiskLevel, RiskLevel, str | None]:
    """Return (base_wind_risk, effective_wind_risk, escalation_reason)."""
    w = max(0.0, float(wind_mph))
    weight = max(0.0, float(load_weight_lb))
    base = classify_wind_base(w)

    if w >= 55.0:
        return base, RiskLevel.NO_TRAVEL, None

    if 45.0 <= w < 55.0 and weight > 30_000.0:
        return (
            base,
            RiskLevel.NO_TRAVEL,
            f"Wind {w:.1f} mph with {weight:,.0f} lb load (>30,000 lb rule) escalated Severe -> No Travel",
        )

    if 35.0 <= w < 45.0 and weight > 40_000.0:
        return (
            base,
            RiskLevel.SEVERE,
            f"Wind {w:.1f} mph with {weight:,.0f} lb load (>40,000 lb rule) escalated High -> Severe",
        )

    return base, base, None


def classify_rain(rain_in_hr: float) -> RiskLevel:
    """Classify liquid rainfall rate (in/hr)."""
    r = max(0.0, float(rain_in_hr))
    if r > 1.00:
        return RiskLevel.NO_TRAVEL
    if r >= 0.50:
        return RiskLevel.SEVERE
    if r >= 0.25:
        return RiskLevel.HIGH
    if r >= 0.10:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_snow(snow_in_hr: float) -> RiskLevel:
    """Classify snowfall rate (in/hr)."""
    s = max(0.0, float(snow_in_hr))
    if s > 3.0:
        return RiskLevel.NO_TRAVEL
    if s >= 2.0:
        return RiskLevel.SEVERE
    if s >= 1.0:
        return RiskLevel.HIGH
    if s >= 0.5:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def _continuous_intensity(value: float, low_end: float, mod_end: float, high_end: float, sev_end: float) -> float:
    """Map a physical measurement smoothly onto [0.0, 1.0] aligned with tier boundaries."""
    v = max(0.0, value)
    if v <= 0.0:
        return 0.0
    if v < low_end:
        return 0.02 + 0.23 * (v / max(low_end, 1e-6))
    if v < mod_end:
        return 0.25 + 0.25 * ((v - low_end) / max(mod_end - low_end, 1e-6))
    if v < high_end:
        return 0.50 + 0.25 * ((v - mod_end) / max(high_end - mod_end, 1e-6))
    if v <= sev_end:
        return 0.75 + 0.20 * ((v - high_end) / max(sev_end - high_end, 1e-6))
    return 1.0


def _tier_floor_intensity(level: RiskLevel) -> float:
    return {
        RiskLevel.LOW: 0.0,
        RiskLevel.MODERATE: 0.28,
        RiskLevel.HIGH: 0.53,
        RiskLevel.SEVERE: 0.78,
        RiskLevel.NO_TRAVEL: 1.0,
    }[level]


def classify_weather(
    wind_mph: float,
    rain_in_hr: float,
    snow_in_hr: float,
    load_weight_lb: float,
) -> WeatherClassification:
    """Compute complete checkpoint weather risk including load-weight rules."""
    w = round(max(0.0, float(wind_mph)), 2)
    r = round(max(0.0, float(rain_in_hr)), 3)
    s = round(max(0.0, float(snow_in_hr)), 3)
    weight = max(0.0, float(load_weight_lb))

    wind_base, wind_effective, escalation_reason = apply_load_weight_rule(w, weight)
    rain_risk = classify_rain(r)
    snow_risk = classify_snow(s)

    base_risk = max(wind_base, rain_risk, snow_risk)
    overall_risk = max(wind_effective, rain_risk, snow_risk)
    load_escalated = overall_risk > base_risk

    factors: list[str] = []
    if wind_effective == overall_risk and (wind_effective > RiskLevel.LOW or w >= 15.0):
        factors.append("Wind (Load Escalated)" if wind_effective > wind_base else "Wind")
    if rain_risk == overall_risk and (rain_risk > RiskLevel.LOW or r > 0.0):
        factors.append("Rain")
    if snow_risk == overall_risk and (snow_risk > RiskLevel.LOW or s > 0.0):
        factors.append("Snow")
    if not factors:
        factors.append("Clear")

    wind_intensity = _continuous_intensity(w, 25.0, 35.0, 45.0, 55.0)
    rain_intensity = _continuous_intensity(r, 0.10, 0.25, 0.50, 1.00)
    snow_intensity = _continuous_intensity(s, 0.50, 1.00, 2.00, 3.00)
    heatmap_intensity = round(
        max(wind_intensity, rain_intensity, snow_intensity, _tier_floor_intensity(overall_risk)),
        3,
    )

    return WeatherClassification(
        wind_mph=w,
        rain_in_hr=r,
        snow_in_hr=s,
        load_weight_lb=weight,
        wind_base_risk=wind_base,
        wind_risk=wind_effective,
        rain_risk=rain_risk,
        snow_risk=snow_risk,
        base_risk=base_risk,
        overall_risk=overall_risk,
        load_escalated=load_escalated,
        escalation_reason=escalation_reason if load_escalated else None,
        dominant_factors=tuple(factors),
        heatmap_intensity=heatmap_intensity,
    )
