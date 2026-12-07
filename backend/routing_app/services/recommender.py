"""Route risk aggregation and deterministic recommendation engine.

Ranking precedence (strictly following specification):
  0. Avoid No Travel miles (safety gate above all drivable options)
  1. Fewest Severe miles
  2. Fewest High miles
  3. Lowest distance-weighted average risk
  4. Shortest travel time
"""
from __future__ import annotations

from dataclasses import dataclass

from .risk_engine import RiskLevel


@dataclass(frozen=True, slots=True)
class CheckpointEvaluation:
    """Evaluated route checkpoint with mile coverage and risk classification."""

    index: int
    mile: float
    segment_miles: float
    lat: float
    lon: float
    eta_iso: str
    elapsed_seconds: float
    wind_mph: float
    wind_gusts_mph: float
    rain_in_hr: float
    snow_in_hr: float
    temperature_f: float | None
    base_risk: RiskLevel
    overall_risk: RiskLevel
    load_escalated: bool
    escalation_reason: str | None
    dominant_factors: tuple[str, ...]
    forecast_capped: bool = False


@dataclass(frozen=True, slots=True)
class RouteSummaryStats:
    """Aggregated miles per risk tier, average risk, and recommendation metrics."""

    total_miles: float
    duration_seconds: float
    low_miles: float
    moderate_miles: float
    high_miles: float
    severe_miles: float
    no_travel_miles: float
    average_risk: float
    max_risk: RiskLevel
    load_escalated_checkpoints: int
    forecast_capped_checkpoints: int
    travel_advisory: str  # "SAFE" | "CAUTION" | "HIGH_RISK" | "DO_NOT_TRAVEL"


def assign_segment_miles(checkpoint_miles: list[float], total_miles: float) -> list[float]:
    """Partition total_miles across checkpoints via midpoint Voronoi boundaries.

    Guarantees sum(segment_miles) == total_miles for non-empty routes.
    """
    n = len(checkpoint_miles)
    if n == 0:
        return []
    if n == 1:
        return [round(max(0.0, total_miles), 4)]

    segments: list[float] = []
    for i in range(n):
        left = 0.0 if i == 0 else (checkpoint_miles[i - 1] + checkpoint_miles[i]) / 2.0
        right = total_miles if i == n - 1 else (checkpoint_miles[i] + checkpoint_miles[i + 1]) / 2.0
        segments.append(max(0.0, right - left))
    return segments


def summarize_route_risk(
    checkpoints: list[CheckpointEvaluation],
    total_miles: float,
    duration_seconds: float,
) -> RouteSummaryStats:
    """Compute mile totals by risk tier and distance-weighted average risk."""
    tier_miles: dict[RiskLevel, float] = {
        RiskLevel.LOW: 0.0,
        RiskLevel.MODERATE: 0.0,
        RiskLevel.HIGH: 0.0,
        RiskLevel.SEVERE: 0.0,
        RiskLevel.NO_TRAVEL: 0.0,
    }
    weighted_risk_sum = 0.0
    max_risk = RiskLevel.LOW
    escalated_count = 0
    capped_count = 0

    for cp in checkpoints:
        tier_miles[cp.overall_risk] += cp.segment_miles
        weighted_risk_sum += float(cp.overall_risk.value) * cp.segment_miles
        if cp.overall_risk > max_risk:
            max_risk = cp.overall_risk
        if cp.load_escalated:
            escalated_count += 1
        if cp.forecast_capped:
            capped_count += 1

    denom = total_miles if total_miles > 0 else max(sum(tier_miles.values()), 1.0)
    avg_risk = weighted_risk_sum / denom

    no_travel = round(tier_miles[RiskLevel.NO_TRAVEL], 2)
    severe = round(tier_miles[RiskLevel.SEVERE], 2)
    high = round(tier_miles[RiskLevel.HIGH], 2)
    moderate = round(tier_miles[RiskLevel.MODERATE], 2)
    low = round(tier_miles[RiskLevel.LOW], 2)

    if no_travel > 0:
        advisory = "DO_NOT_TRAVEL"
    elif severe > 0:
        advisory = "HIGH_RISK"
    elif high > 0 or moderate > 0:
        advisory = "CAUTION"
    else:
        advisory = "SAFE"

    return RouteSummaryStats(
        total_miles=round(total_miles, 2),
        duration_seconds=round(duration_seconds, 1),
        low_miles=low,
        moderate_miles=moderate,
        high_miles=high,
        severe_miles=severe,
        no_travel_miles=no_travel,
        average_risk=round(avg_risk, 3),
        max_risk=max_risk,
        load_escalated_checkpoints=escalated_count,
        forecast_capped_checkpoints=capped_count,
        travel_advisory=advisory,
    )


def route_sort_key(stats: RouteSummaryStats) -> tuple[float, float, float, float, float]:
    """Deterministic comparison key matching the recommendation priority rules."""
    return (
        round(stats.no_travel_miles, 2),
        round(stats.severe_miles, 2),
        round(stats.high_miles, 2),
        round(stats.average_risk, 4),
        round(stats.duration_seconds, 1),
    )


def format_duration_short(seconds: float) -> str:
    total_mins = max(1, round(seconds / 60))
    hours, mins = divmod(total_mins, 60)
    if hours == 0:
        return f"{mins}m"
    return f"{hours}h {mins}m"


def build_recommendation_reason(
    best_name: str,
    best_stats: RouteSummaryStats,
    other_routes: list[tuple[str, RouteSummaryStats]],
) -> str:
    """Create a transparent, data-backed explanation of why the top route won."""
    if best_stats.no_travel_miles > 0:
        return (
            f"All routes encounter No Travel conditions. {best_name} minimizes exposure "
            f"({best_stats.no_travel_miles:.1f} No Travel mi, {best_stats.severe_miles:.1f} Severe mi); "
            "consider delaying departure using the 0–48h forecast slider."
        )

    parts = [
        f"{best_name} is recommended with {best_stats.severe_miles:.1f} Severe mi",
        f"{best_stats.high_miles:.1f} High mi",
        f"avg risk {best_stats.average_risk:.2f}/5.0",
        f"and {format_duration_short(best_stats.duration_seconds)} ETA",
    ]
    headline = ", ".join(parts) + "."

    comparisons: list[str] = []
    for name, st in other_routes:
        if st.no_travel_miles > best_stats.no_travel_miles:
            comparisons.append(f"avoids {st.no_travel_miles:.1f} No Travel mi on {name}")
        elif st.severe_miles > best_stats.severe_miles:
            comparisons.append(f"saves {st.severe_miles - best_stats.severe_miles:.1f} Severe mi vs {name}")
        elif st.high_miles > best_stats.high_miles:
            comparisons.append(f"saves {st.high_miles - best_stats.high_miles:.1f} High mi vs {name}")
        elif st.average_risk > best_stats.average_risk + 0.01:
            comparisons.append(f"has lower avg risk than {name} ({st.average_risk:.2f})")
        elif st.duration_seconds > best_stats.duration_seconds + 60:
            diff_min = round((st.duration_seconds - best_stats.duration_seconds) / 60)
            comparisons.append(f"is {diff_min}m faster than {name}")

    if comparisons:
        return f"{headline} It {', and '.join(comparisons[:2])}."
    return headline
