"""Unit tests for deterministic risk classification, load rules, and route ranking."""
from __future__ import annotations

import pytest

from routing_app.services.recommender import (
    CheckpointEvaluation,
    assign_segment_miles,
    route_sort_key,
    summarize_route_risk,
)
from routing_app.services.risk_engine import (
    RiskLevel,
    classify_rain,
    classify_snow,
    classify_weather,
    classify_wind_base,
)


class TestWeatherThresholds:
    @pytest.mark.parametrize(
        ("wind_mph", "expected"),
        [
            (0.0, RiskLevel.LOW),
            (24.99, RiskLevel.LOW),
            (25.0, RiskLevel.MODERATE),
            (34.9, RiskLevel.MODERATE),
            (35.0, RiskLevel.HIGH),
            (44.9, RiskLevel.HIGH),
            (45.0, RiskLevel.SEVERE),
            (54.9, RiskLevel.SEVERE),
            (55.0, RiskLevel.NO_TRAVEL),
            (72.0, RiskLevel.NO_TRAVEL),
        ],
    )
    def test_wind_thresholds(self, wind_mph: float, expected: RiskLevel) -> None:
        assert classify_wind_base(wind_mph) == expected

    @pytest.mark.parametrize(
        ("rain_in_hr", "expected"),
        [
            (0.0, RiskLevel.LOW),
            (0.09, RiskLevel.LOW),
            (0.10, RiskLevel.MODERATE),
            (0.24, RiskLevel.MODERATE),
            (0.25, RiskLevel.HIGH),
            (0.49, RiskLevel.HIGH),
            (0.50, RiskLevel.SEVERE),
            (1.00, RiskLevel.SEVERE),
            (1.01, RiskLevel.NO_TRAVEL),
        ],
    )
    def test_rain_thresholds(self, rain_in_hr: float, expected: RiskLevel) -> None:
        assert classify_rain(rain_in_hr) == expected

    @pytest.mark.parametrize(
        ("snow_in_hr", "expected"),
        [
            (0.0, RiskLevel.LOW),
            (0.49, RiskLevel.LOW),
            (0.50, RiskLevel.MODERATE),
            (0.99, RiskLevel.MODERATE),
            (1.00, RiskLevel.HIGH),
            (1.99, RiskLevel.HIGH),
            (2.00, RiskLevel.SEVERE),
            (3.00, RiskLevel.SEVERE),
            (3.01, RiskLevel.NO_TRAVEL),
        ],
    )
    def test_snow_thresholds(self, snow_in_hr: float, expected: RiskLevel) -> None:
        assert classify_snow(snow_in_hr) == expected


class TestLoadWeightRules:
    def test_55_mph_no_travel_even_empty_load(self) -> None:
        res = classify_weather(wind_mph=55.0, rain_in_hr=0.0, snow_in_hr=0.0, load_weight_lb=0.0)
        assert res.overall_risk == RiskLevel.NO_TRAVEL
        assert res.load_escalated is False

    def test_45_to_54_mph_under_or_equal_30k_remains_severe(self) -> None:
        res = classify_weather(wind_mph=48.0, rain_in_hr=0.0, snow_in_hr=0.0, load_weight_lb=30_000.0)
        assert res.overall_risk == RiskLevel.SEVERE
        assert res.load_escalated is False

    def test_45_to_54_mph_over_30k_escalates_to_no_travel(self) -> None:
        res = classify_weather(wind_mph=48.0, rain_in_hr=0.0, snow_in_hr=0.0, load_weight_lb=30_001.0)
        assert res.base_risk == RiskLevel.SEVERE
        assert res.overall_risk == RiskLevel.NO_TRAVEL
        assert res.load_escalated is True
        assert res.escalation_reason is not None

    def test_35_to_44_mph_under_or_equal_40k_remains_high(self) -> None:
        res = classify_weather(wind_mph=40.0, rain_in_hr=0.0, snow_in_hr=0.0, load_weight_lb=40_000.0)
        assert res.overall_risk == RiskLevel.HIGH
        assert res.load_escalated is False

    def test_35_to_44_mph_over_40k_escalates_to_severe(self) -> None:
        res = classify_weather(wind_mph=40.0, rain_in_hr=0.0, snow_in_hr=0.0, load_weight_lb=40_500.0)
        assert res.base_risk == RiskLevel.HIGH
        assert res.overall_risk == RiskLevel.SEVERE
        assert res.load_escalated is True

    def test_rain_or_snow_can_still_dominate_when_higher_than_wind(self) -> None:
        res = classify_weather(wind_mph=15.0, rain_in_hr=0.75, snow_in_hr=0.0, load_weight_lb=45_000.0)
        assert res.overall_risk == RiskLevel.SEVERE
        assert res.load_escalated is False
        assert "Rain" in res.dominant_factors


class TestRecommenderRanking:
    @staticmethod
    def _make_cp(idx: int, mile: float, seg: float, risk: RiskLevel) -> CheckpointEvaluation:
        return CheckpointEvaluation(
            index=idx,
            mile=mile,
            segment_miles=seg,
            lat=40.0,
            lon=-95.0,
            eta_iso="2026-12-06T10:00:00-06:00",
            elapsed_seconds=idx * 3600.0,
            wind_mph=10.0,
            wind_gusts_mph=14.0,
            rain_in_hr=0.0,
            snow_in_hr=0.0,
            temperature_f=42.0,
            base_risk=risk,
            overall_risk=risk,
            load_escalated=False,
            escalation_reason=None,
            dominant_factors=("Clear",),
        )

    def test_segment_miles_sum_to_total(self) -> None:
        segs = assign_segment_miles([0.0, 25.0, 50.0, 75.0, 92.4], 92.4)
        assert pytest.approx(sum(segs), abs=1e-6) == 92.4
        assert segs[0] == pytest.approx(12.5)
        assert segs[1] == pytest.approx(25.0)

    def test_ranking_priority_order(self) -> None:
        # Route A: 0 No Travel, 0 Severe, 25 High, avg risk 1.5, 6h
        st_a = summarize_route_risk(
            [self._make_cp(0, 0, 75, RiskLevel.LOW), self._make_cp(1, 75, 25, RiskLevel.HIGH)],
            total_miles=100.0,
            duration_seconds=6 * 3600,
        )
        # Route B: 0 No Travel, 10 Severe, 0 High, faster (4h) -> must lose to A (fewer Severe miles)
        st_b = summarize_route_risk(
            [self._make_cp(0, 0, 90, RiskLevel.LOW), self._make_cp(1, 90, 10, RiskLevel.SEVERE)],
            total_miles=100.0,
            duration_seconds=4 * 3600,
        )
        # Route C: 0 No Travel, 0 Severe, 0 High, all Moderate (avg risk 2.0), 7h -> beats A (fewer High miles)
        st_c = summarize_route_risk(
            [self._make_cp(0, 0, 100, RiskLevel.MODERATE)],
            total_miles=100.0,
            duration_seconds=7 * 3600,
        )
        # Route D: 5 No Travel miles -> must rank last
        st_d = summarize_route_risk(
            [self._make_cp(0, 0, 95, RiskLevel.LOW), self._make_cp(1, 95, 5, RiskLevel.NO_TRAVEL)],
            total_miles=100.0,
            duration_seconds=3 * 3600,
        )

        ranked = sorted(
            [("A", st_a), ("B", st_b), ("C", st_c), ("D", st_d)],
            key=lambda x: route_sort_key(x[1]),
        )
        assert [name for name, _ in ranked] == ["C", "A", "B", "D"]
