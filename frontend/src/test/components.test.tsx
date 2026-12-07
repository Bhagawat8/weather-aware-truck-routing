import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CheckpointPanel } from "../components/CheckpointPanel";
import { ForecastSlider } from "../components/ForecastSlider";
import { RouteCards } from "../components/RouteCards";
import type { HeatmapTimeline, RouteOption } from "../types/routing";

const SAMPLE_ROUTE: RouteOption = {
  route_id: "route-1",
  name: "I-80 E",
  source: "valhalla_truck",
  rank: 1,
  is_recommended: true,
  duration_formatted: "15h 20m",
  summary: {
    total_miles: 1000,
    duration_seconds: 55200,
    low_miles: 850,
    moderate_miles: 100,
    high_miles: 50,
    severe_miles: 0,
    no_travel_miles: 0,
    average_risk: 1.2,
    max_risk: 3,
    max_risk_label: "High",
    load_escalated_checkpoints: 1,
    forecast_capped_checkpoints: 1,
    travel_advisory: "CAUTION",
  },
  geometry: [
    [-104.9, 39.7],
    [-87.6, 41.8],
  ],
  checkpoints: [
    {
      index: 0,
      mile: 0,
      segment_miles: 25,
      lat: 39.7,
      lon: -104.9,
      eta_iso: "2026-12-06T08:00:00-07:00",
      elapsed_seconds: 0,
      wind_mph: 10.5,
      wind_gusts_mph: 15,
      rain_in_hr: 0,
      snow_in_hr: 0,
      temperature_f: 40,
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
      mile: 25,
      segment_miles: 25,
      lat: 40.1,
      lon: -103.5,
      eta_iso: "2026-12-06T08:30:00-07:00",
      elapsed_seconds: 1800,
      wind_mph: 38.2,
      wind_gusts_mph: 46,
      rain_in_hr: 0,
      snow_in_hr: 0,
      temperature_f: 36,
      base_risk: 3,
      base_risk_label: "High",
      overall_risk: 4,
      overall_risk_label: "Severe",
      overall_risk_slug: "severe",
      load_escalated: true,
      escalation_reason: "Wind 38.2 mph with 42,000 lb load (>40,000 lb rule) escalated High -> Severe",
      dominant_factors: ["Wind (Load Escalated)"],
      forecast_capped: true,
    },
  ],
};

const SAMPLE_HEATMAP: HeatmapTimeline = {
  anchor_utc: "2026-12-06T15:00:00Z",
  hours: 48,
  points: [[39.7, -104.9]],
  timestamps_utc: Array.from({ length: 49 }, (_, i) =>
    new Date(Date.UTC(2026, 11, 6, 15 + i, 0, 0)).toISOString()
  ),
  frames: Array.from({ length: 49 }, (_, i) => [[0.3, 20 + i * 0.5, 0.1, 0, 2]]),
};

describe("RouteCards", () => {
  it("renders recommendation, departure tip, forecast cap notice, and route metrics", () => {
    const onSelect = vi.fn();
    render(
      <RouteCards
        routes={[SAMPLE_ROUTE]}
        selectedRouteId="route-1"
        recommendationReason="I-80 E is recommended."
        departureTip="Delaying +6h avoids Severe miles."
        hasNoTravelWarning={false}
        hasForecastCapWarning={true}
        onSelectRoute={onSelect}
      />
    );

    expect(screen.getByText("Best Route Recommendation")).toBeInTheDocument();
    expect(screen.getByText("Delaying +6h avoids Severe miles.")).toBeInTheDocument();
    expect(screen.getByText(/exceed the 16-day forecast horizon/i)).toBeInTheDocument();
    expect(screen.getByText("I-80 E")).toBeInTheDocument();

    fireEvent.click(screen.getByText("I-80 E"));
    expect(onSelect).toHaveBeenCalledWith("route-1");
  });
});

describe("CheckpointPanel", () => {
  it("filters elevated checkpoints and triggers click callback", () => {
    const onSelectCp = vi.fn();
    render(
      <CheckpointPanel
        route={SAMPLE_ROUTE}
        selectedCheckpointIndex={null}
        onSelectCheckpoint={onSelectCp}
      />
    );

    expect(screen.getByText("Mi 0")).toBeInTheDocument();
    expect(screen.getByText("Mi 25")).toBeInTheDocument();
    expect(screen.getByText(/Forecast capped at 16-day weather horizon/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Mod+ Only" }));
    expect(screen.queryByText("Mi 0")).not.toBeInTheDocument();
    expect(screen.getByText("Mi 25")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Worst Hazard" }));
    expect(onSelectCp).toHaveBeenCalledWith(SAMPLE_ROUTE.checkpoints[1]);
  });
});

describe("ForecastSlider", () => {
  it("scrubs forecast hour, jumps on tick buttons, and switches heatmap metric modes", () => {
    const onChangeHour = vi.fn();
    const onTogglePlay = vi.fn();
    const onChangeLayer = vi.fn();

    render(
      <ForecastSlider
        heatmap={SAMPLE_HEATMAP}
        originOffsetSeconds={-25200}
        hourIndex={6}
        isPlaying={false}
        layerMode="risk"
        onChangeHour={onChangeHour}
        onTogglePlay={onTogglePlay}
        onChangeLayerMode={onChangeLayer}
      />
    );

    expect(screen.getByText("+6h Forecast")).toBeInTheDocument();
    const slider = screen.getByLabelText(/0 to 48 hour weather forecast slider/i);
    fireEvent.change(slider, { target: { value: "18" } });
    expect(onChangeHour).toHaveBeenCalledWith(18);

    fireEvent.click(screen.getByRole("button", { name: "+24h" }));
    expect(onChangeHour).toHaveBeenCalledWith(24);

    fireEvent.click(screen.getByRole("button", { name: "Wind" }));
    expect(onChangeLayer).toHaveBeenCalledWith("wind");
  });
});
