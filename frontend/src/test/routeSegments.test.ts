import { describe, expect, it } from "vitest";
import { normalizeApiBase } from "../api/client";
import type { RouteOption } from "../types/routing";
import { RISK_META, formatIsoClock, formatSliderTimestamp, formatUtcOffset } from "../utils/format";
import { buildRiskColoredSegments } from "../utils/routeSegments";

function makeRoute(): RouteOption {
  return {
    route_id: "route-1",
    name: "I-80 E",
    source: "valhalla_truck",
    rank: 1,
    is_recommended: true,
    duration_formatted: "2h 0m",
    summary: {
      total_miles: 100,
      duration_seconds: 7200,
      low_miles: 50,
      moderate_miles: 0,
      high_miles: 25,
      severe_miles: 25,
      no_travel_miles: 0,
      average_risk: 2.25,
      max_risk: 4,
      max_risk_label: "Severe",
      load_escalated_checkpoints: 1,
      forecast_capped_checkpoints: 0,
      travel_advisory: "HIGH_RISK",
    },
    geometry: [
      [-104.0, 40.0],
      [-103.5, 40.0],
      [-103.0, 40.0],
      [-102.5, 40.0],
      [-102.0, 40.0],
    ],
    checkpoints: [
      {
        index: 0,
        mile: 0,
        segment_miles: 25,
        lat: 40.0,
        lon: -104.0,
        eta_iso: "2026-12-06T08:00:00-07:00",
        elapsed_seconds: 0,
        wind_mph: 10,
        wind_gusts_mph: 15,
        rain_in_hr: 0,
        snow_in_hr: 0,
        temperature_f: 38,
        base_risk: 1,
        base_risk_label: "Low",
        overall_risk: 1,
        overall_risk_label: "Low",
        overall_risk_slug: "low",
        load_escalated: false,
        escalation_reason: null,
        dominant_factors: ["Clear"],
        forecast_capped: false,
      },
      {
        index: 1,
        mile: 50,
        segment_miles: 50,
        lat: 40.0,
        lon: -103.0,
        eta_iso: "2026-12-06T09:00:00-07:00",
        elapsed_seconds: 3600,
        wind_mph: 40,
        wind_gusts_mph: 52,
        rain_in_hr: 0,
        snow_in_hr: 0,
        temperature_f: 35,
        base_risk: 3,
        base_risk_label: "High",
        overall_risk: 4,
        overall_risk_label: "Severe",
        overall_risk_slug: "severe",
        load_escalated: true,
        escalation_reason: "Wind 40.0 mph + >40,000 lb rule",
        dominant_factors: ["Wind (Load Escalated)"],
        forecast_capped: false,
      },
      {
        index: 2,
        mile: 100,
        segment_miles: 25,
        lat: 40.0,
        lon: -102.0,
        eta_iso: "2026-12-06T10:00:00-07:00",
        elapsed_seconds: 7200,
        wind_mph: 12,
        wind_gusts_mph: 18,
        rain_in_hr: 0,
        snow_in_hr: 0,
        temperature_f: 39,
        base_risk: 1,
        base_risk_label: "Low",
        overall_risk: 1,
        overall_risk_label: "Low",
        overall_risk_slug: "low",
        load_escalated: false,
        escalation_reason: null,
        dominant_factors: ["Clear"],
        forecast_capped: false,
      },
    ],
  };
}

describe("buildRiskColoredSegments", () => {
  it("slices route geometry into contiguous color-coded spans matching checkpoints", () => {
    const route = makeRoute();
    const segments = buildRiskColoredSegments(route);

    expect(segments).toHaveLength(3);
    expect(segments[0].properties.risk).toBe(1);
    expect(segments[0].properties.color).toBe(RISK_META[1].color);
    expect(segments[1].properties.risk).toBe(4);
    expect(segments[1].properties.color).toBe(RISK_META[4].color);
    expect(segments[2].properties.risk).toBe(1);
  });

  it("merges adjacent checkpoints sharing the same risk tier", () => {
    const route = makeRoute();
    route.checkpoints[1].overall_risk = 1;
    const segments = buildRiskColoredSegments(route);

    expect(segments).toHaveLength(1);
    expect(segments[0].properties.risk).toBe(1);
    expect(segments[0].geometry.coordinates[0]).toEqual([-104.0, 40.0]);
    expect(segments[0].geometry.coordinates.at(-1)).toEqual([-102.0, 40.0]);
  });
});

describe("formatting utilities", () => {
  it("formats ISO wall clock timestamps, timezone offsets, and slider ticks", () => {
    expect(formatIsoClock("2026-12-06T15:30:00-07:00")).toContain("3:30 PM");
    expect(formatUtcOffset(-25200, "America/Denver")).toBe("America/Denver (UTC-7)");
    expect(formatSliderTimestamp("2026-12-06T20:00:00Z", -21600)).toContain("2:00 PM");
  });
});

describe("normalizeApiBase", () => {
  it("normalizes empty, bare Render service name, host-only, and full URLs", () => {
    expect(normalizeApiBase("")).toBe("");
    expect(normalizeApiBase("spotter-routing-api")).toBe("https://spotter-routing-api.onrender.com");
    expect(normalizeApiBase("spotter-routing-api.onrender.com/")).toBe(
      "https://spotter-routing-api.onrender.com"
    );
    expect(normalizeApiBase("https://spotter-routing-api.onrender.com/")).toBe(
      "https://spotter-routing-api.onrender.com"
    );
  });
});
