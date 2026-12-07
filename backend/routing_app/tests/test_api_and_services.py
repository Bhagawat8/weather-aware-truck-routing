"""Integration tests for checkpoint sampling, interpolation, and REST endpoints."""
from __future__ import annotations

import threading
from datetime import datetime, timezone
from unittest.mock import patch

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from routing_app.services.geocoding import GeoPoint
from routing_app.services.routing import RouteOptionData, sample_route_checkpoints
from routing_app.services.trip_analyzer import analyze_trip
from routing_app.services.weather import HourlyWeatherSeries, interpolate_weather_at


@pytest.fixture(autouse=True)
def _clear_cache_between_tests():
    cache.clear()
    yield
    cache.clear()


def _build_synthetic_route(route_id: str, name: str, lat_offset: float, miles: float, dur_s: float) -> RouteOptionData:
    coords = [
        (40.0, -100.0),
        (40.0 + lat_offset, -98.0),
        (40.0 + lat_offset, -96.0),
        (40.0, -94.0),
    ]
    return RouteOptionData(
        route_id=route_id,
        name=name,
        source="valhalla_truck",
        total_miles=miles,
        duration_seconds=dur_s,
        coordinates=coords,
        cum_miles=[0.0, miles * 0.33, miles * 0.66, miles],
        cum_seconds=[0.0, dur_s * 0.33, dur_s * 0.66, dur_s],
    )


class TestSamplingAndInterpolation:
    @pytest.mark.parametrize("interval", [10, 25, 50])
    def test_checkpoint_sampling_intervals(self, interval: int) -> None:
        route = _build_synthetic_route("r1", "Route 1: I-80 E", 0.0, 120.0, 7200.0)
        cps = sample_route_checkpoints(route, interval)
        assert cps[0].mile == 0.0
        assert cps[-1].mile == 120.0
        for i in range(1, len(cps) - 1):
            assert cps[i].mile - cps[i - 1].mile == pytest.approx(float(interval))

    def test_hourly_linear_interpolation(self) -> None:
        base = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)
        h0 = int(base.timestamp() // 3600)
        series = HourlyWeatherSeries(
            epoch_hours=[h0, h0 + 1],
            wind_mph=[20.0, 40.0],
            wind_gusts_mph=[25.0, 50.0],
            rain_in_hr=[0.10, 0.30],
            snow_in_hr=[0.0, 0.0],
            temperature_f=[40.0, 36.0],
        )
        half_past = datetime(2026, 12, 6, 12, 30, tzinfo=timezone.utc)
        wx = interpolate_weather_at(series, half_past)
        assert wx.wind_mph == pytest.approx(30.0)
        assert wx.rain_in_hr == pytest.approx(0.20)
        assert wx.temperature_f == pytest.approx(38.0)


@pytest.mark.django_db
class TestAnalyzeRoutesEndpoint:
    def test_root_returns_200_spa_or_api_json(self, tmp_path, settings) -> None:
        client = APIClient()
        # Case 1: without frontend/dist -> clean JSON overview instead of 404
        settings.FRONTEND_DIST_DIR = tmp_path / "missing_dist"
        res_api = client.get("/")
        assert res_api.status_code == 200
        assert res_api.json()["status"] == "ok"

        # Case 2: with built frontend/dist -> serves SPA index.html and assets
        dist = tmp_path / "dist"
        (dist / "assets").mkdir(parents=True)
        (dist / "index.html").write_text("<html><body>SpotterRoute</body></html>", encoding="utf-8")
        (dist / "assets" / "app.js").write_text("console.log('ok');", encoding="utf-8")
        settings.FRONTEND_DIST_DIR = dist

        res_spa = client.get("/")
        assert res_spa.status_code == 200
        assert "SpotterRoute" in res_spa.content.decode("utf-8")

        res_asset = client.get("/assets/app.js")
        assert res_asset.status_code == 200
        assert "javascript" in res_asset["Content-Type"]

    def test_health_and_presets(self) -> None:
        client = APIClient()
        res_health = client.get("/api/health/")
        assert res_health.status_code == 200
        assert res_health.json()["status"] == "ok"

        res_presets = client.get("/api/presets/")
        assert res_presets.status_code == 200
        assert len(res_presets.json()["presets"]) >= 3

    def test_analyze_routes_returns_3_ranked_routes_and_49h_heatmap(self) -> None:
        r1 = _build_synthetic_route("route-1", "Route 1: I-80 E", 0.0, 100.0, 5400.0)
        r2 = _build_synthetic_route("route-2", "Route 2: I-70 E", 0.8, 110.0, 6000.0)
        r3 = _build_synthetic_route("route-3", "Route 3: US-30 E", -0.8, 115.0, 6300.0)

        base_dt = datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)
        h0 = int(base_dt.timestamp() // 3600)
        epochs = [h0 + i for i in range(96)]

        def _fake_weather_batch(coords: list[tuple[float, float]], forecast_days: int = 7) -> dict:
            out = {}
            for lat, lon in coords:
                key = (round(lat, 5), round(lon, 5))
                # Make northern route (r2, lat ~ 40.8) windy (40 mph -> Severe for >40k lb)
                # Make central route (r1, lat ~ 40.0) calm (12 mph -> Low)
                # Make southern route (r3, lat ~ 39.2) moderate rain (0.18 in/hr -> Moderate)
                if lat > 40.4:
                    winds = [40.0] * len(epochs)
                    rains = [0.0] * len(epochs)
                elif lat < 39.6:
                    winds = [15.0] * len(epochs)
                    rains = [0.18] * len(epochs)
                else:
                    winds = [12.0] * len(epochs)
                    rains = [0.0] * len(epochs)
                out[key] = HourlyWeatherSeries(
                    epoch_hours=epochs,
                    wind_mph=winds,
                    wind_gusts_mph=[w + 5.0 for w in winds],
                    rain_in_hr=rains,
                    snow_in_hr=[0.0] * len(epochs),
                    temperature_f=[45.0] * len(epochs),
                )
            return out

        with (
            patch("routing_app.services.trip_analyzer.fetch_origin_timezone", return_value=("America/Chicago", -21600)),
            patch("routing_app.services.trip_analyzer.fetch_three_routes", return_value=[r1, r2, r3]),
            patch("routing_app.services.trip_analyzer.fetch_weather_batch", side_effect=_fake_weather_batch),
            patch(
                "routing_app.services.trip_analyzer.resolve_location",
                side_effect=[
                    GeoPoint("Origin City", 40.0, -100.0),
                    GeoPoint("Dest City", 40.0, -94.0),
                ],
            ),
        ):
            client = APIClient()
            response = client.post(
                "/api/analyze-routes/",
                {
                    "origin": "Origin City",
                    "destination": "Dest City",
                    "departure_time": "2026-12-06T08:00",
                    "load_weight_lb": 42000,
                    "sample_interval_miles": 25,
                },
                format="json",
            )

        assert response.status_code == 200
        body = response.json()
        assert len(body["routes"]) == 3
        assert body["routes"][0]["is_recommended"] is True
        assert body["routes"][0]["route_id"] == "route-1"
        assert body["routes"][-1]["route_id"] == "route-2"
        assert body["routes"][-1]["summary"]["severe_miles"] > 0
        assert body["routes"][-1]["summary"]["load_escalated_checkpoints"] > 0
        assert body["heatmap"]["hours"] == 48
        assert len(body["heatmap"]["frames"]) == 49
        assert len(body["heatmap"]["points"]) > 0
        assert body["recommendation"]["has_forecast_cap_warning"] is False

    def test_forecast_capped_flag_propagates_when_eta_exceeds_horizon(self) -> None:
        r1 = _build_synthetic_route("route-1", "I-80 E", 0.0, 100.0, 5400.0)
        base_dt = datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)
        h0 = int(base_dt.timestamp() // 3600)
        # Only provide 2 hours of data while departure is 20 days out -> triggers forecast_capped
        epochs = [h0, h0 + 1]

        def _short_weather_batch(coords: list[tuple[float, float]], forecast_days: int = 7) -> dict:
            return {
                (round(lat, 5), round(lon, 5)): HourlyWeatherSeries(
                    epoch_hours=epochs,
                    wind_mph=[12.0, 12.0],
                    wind_gusts_mph=[16.0, 16.0],
                    rain_in_hr=[0.0, 0.0],
                    snow_in_hr=[0.0, 0.0],
                    temperature_f=[45.0, 45.0],
                )
                for lat, lon in coords
            }

        with (
            patch("routing_app.services.trip_analyzer.fetch_origin_timezone", return_value=("UTC", 0)),
            patch("routing_app.services.trip_analyzer.fetch_three_routes", return_value=[r1]),
            patch("routing_app.services.trip_analyzer.fetch_weather_batch", side_effect=_short_weather_batch),
            patch(
                "routing_app.services.trip_analyzer.resolve_location",
                side_effect=[
                    GeoPoint("Origin", 40.0, -100.0),
                    GeoPoint("Dest", 40.0, -94.0),
                ],
            ),
        ):
            client = APIClient()
            response = client.post(
                "/api/analyze-routes/",
                {
                    "origin": "Origin",
                    "destination": "Dest",
                    "departure_time": "2026-12-26T08:00",
                    "load_weight_lb": 20000,
                    "sample_interval_miles": 25,
                },
                format="json",
            )

        assert response.status_code == 200
        body = response.json()
        assert body["recommendation"]["has_forecast_cap_warning"] is True
        assert body["routes"][0]["summary"]["forecast_capped_checkpoints"] > 0
        assert body["routes"][0]["checkpoints"][0]["forecast_capped"] is True

    def test_singleflight_and_response_cache_prevent_duplicate_upstream_calls(self) -> None:
        r1 = _build_synthetic_route("route-1", "I-80 E", 0.0, 100.0, 5400.0)
        base_dt = datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)
        h0 = int(base_dt.timestamp() // 3600)
        epochs = [h0 + i for i in range(64)]

        def _fake_wx(coords: list[tuple[float, float]], forecast_days: int = 7) -> dict:
            return {
                (round(lat, 5), round(lon, 5)): HourlyWeatherSeries(
                    epoch_hours=epochs,
                    wind_mph=[14.0] * len(epochs),
                    wind_gusts_mph=[18.0] * len(epochs),
                    rain_in_hr=[0.0] * len(epochs),
                    snow_in_hr=[0.0] * len(epochs),
                    temperature_f=[45.0] * len(epochs),
                )
                for lat, lon in coords
            }

        with (
            patch("routing_app.services.trip_analyzer.fetch_origin_timezone", return_value=("UTC", 0)),
            patch("routing_app.services.trip_analyzer.fetch_three_routes", return_value=[r1]) as mock_routes,
            patch("routing_app.services.trip_analyzer.fetch_weather_batch", side_effect=_fake_wx) as mock_wx,
        ):
            orig = GeoPoint("Denver", 39.7392, -104.9903)
            dest = GeoPoint("Chicago", 41.8781, -87.6298)
            results: list[dict] = []
            barrier = threading.Barrier(2)

            def _worker() -> None:
                barrier.wait()
                results.append(analyze_trip(orig, dest, "2026-12-06T08:00", 35000, 25))

            t1 = threading.Thread(target=_worker)
            t2 = threading.Thread(target=_worker)
            t1.start()
            t2.start()
            t1.join()
            t2.join()

            assert len(results) == 2
            assert mock_routes.call_count == 1
            assert mock_wx.call_count == 1

            # Subsequent call hits response cache directly
            cached_res = analyze_trip(orig, dest, "2026-12-06T08:00", 35000, 25)
            assert cached_res["routes"][0]["route_id"] == "route-1"
            assert mock_routes.call_count == 1
