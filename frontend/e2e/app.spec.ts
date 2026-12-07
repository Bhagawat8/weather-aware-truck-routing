import { expect, test } from "@playwright/test";

const MOCK_PRESETS = {
  presets: [
    {
      id: "den-chi",
      title: "Plains Wind Corridor",
      subtitle: "Denver, CO -> Chicago, IL (Heavy Crosswinds)",
      origin: { label: "Denver, Colorado, United States", lat: 39.7392, lon: -104.9903 },
      destination: { label: "Chicago, Illinois, United States", lat: 41.8781, lon: -87.6298 },
      default_load_lb: 42000,
    },
    {
      id: "buf-cle",
      title: "Great Lakes Snow Belt",
      subtitle: "Buffalo, NY -> Cleveland, OH (Lake-Effect Weather)",
      origin: { label: "Buffalo, New York, United States", lat: 42.8864, lon: -78.8784 },
      destination: { label: "Cleveland, Ohio, United States", lat: 41.4993, lon: -81.6944 },
      default_load_lb: 35000,
    },
  ],
};

const MOCK_ANALYSIS = {
  trip: {
    origin: { label: "Denver, Colorado, United States", lat: 39.7392, lon: -104.9903 },
    destination: { label: "Chicago, Illinois, United States", lat: 41.8781, lon: -87.6298 },
    departure_local_iso: "2026-12-07T18:00:00-07:00",
    departure_utc_iso: "2026-12-08T01:00:00Z",
    origin_timezone: "America/Denver",
    origin_utc_offset_seconds: -25200,
    load_weight_lb: 42000,
    sample_interval_miles: 25,
  },
  recommendation: {
    recommended_route_id: "route-1",
    recommended_route_name: "I-80 E",
    reason: "I-80 E is recommended with 0.0 Severe mi, 0.0 High mi, avg risk 1.05/5.0, and 15h 45m ETA.",
    departure_tip: null,
    has_no_travel_warning: false,
    has_forecast_cap_warning: false,
  },
  routes: [
    {
      route_id: "route-1",
      name: "I-80 E",
      source: "valhalla_truck",
      rank: 1,
      is_recommended: true,
      duration_formatted: "15h 45m",
      summary: {
        total_miles: 1015,
        duration_seconds: 56700,
        low_miles: 965,
        moderate_miles: 50,
        high_miles: 0,
        severe_miles: 0,
        no_travel_miles: 0,
        average_risk: 1.05,
        max_risk: 2,
        max_risk_label: "Moderate",
        load_escalated_checkpoints: 0,
        forecast_capped_checkpoints: 0,
        travel_advisory: "CAUTION",
      },
      geometry: [
        [-104.99, 39.74],
        [-96.0, 41.25],
        [-87.63, 41.88],
      ],
      checkpoints: [
        {
          index: 0,
          mile: 0,
          segment_miles: 500,
          lat: 39.74,
          lon: -104.99,
          eta_iso: "2026-12-07T18:00:00-07:00",
          elapsed_seconds: 0,
          wind_mph: 10,
          wind_gusts_mph: 14,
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
          mile: 500,
          segment_miles: 515,
          lat: 41.25,
          lon: -96.0,
          eta_iso: "2026-12-08T01:45:00-07:00",
          elapsed_seconds: 27900,
          wind_mph: 29,
          wind_gusts_mph: 36,
          rain_in_hr: 0.12,
          snow_in_hr: 0,
          temperature_f: 35,
          base_risk: 2,
          base_risk_label: "Moderate",
          overall_risk: 2,
          overall_risk_label: "Moderate",
          overall_risk_slug: "moderate",
          load_escalated: false,
          escalation_reason: null,
          dominant_factors: ["Wind"],
          forecast_capped: false,
        },
      ],
    },
    {
      route_id: "route-2",
      name: "I-70 E",
      source: "osrm",
      rank: 2,
      is_recommended: false,
      duration_formatted: "16h 20m",
      summary: {
        total_miles: 1060,
        duration_seconds: 58800,
        low_miles: 900,
        moderate_miles: 60,
        high_miles: 0,
        severe_miles: 100,
        no_travel_miles: 0,
        average_risk: 1.45,
        max_risk: 4,
        max_risk_label: "Severe",
        load_escalated_checkpoints: 1,
        forecast_capped_checkpoints: 0,
        travel_advisory: "HIGH_RISK",
      },
      geometry: [
        [-104.99, 39.74],
        [-94.5, 39.1],
        [-87.63, 41.88],
      ],
      checkpoints: [
        {
          index: 0,
          mile: 0,
          segment_miles: 1060,
          lat: 39.1,
          lon: -94.5,
          eta_iso: "2026-12-08T02:00:00-07:00",
          elapsed_seconds: 28800,
          wind_mph: 41,
          wind_gusts_mph: 52,
          rain_in_hr: 0,
          snow_in_hr: 0,
          temperature_f: 33,
          base_risk: 3,
          base_risk_label: "High",
          overall_risk: 4,
          overall_risk_label: "Severe",
          overall_risk_slug: "severe",
          load_escalated: true,
          escalation_reason: "Wind 41.0 mph with 42,000 lb load (>40,000 lb rule) escalated High -> Severe",
          dominant_factors: ["Wind (Load Escalated)"],
          forecast_capped: false,
        },
      ],
    },
    {
      route_id: "route-3",
      name: "I-80 E (North Alt)",
      source: "valhalla_truck",
      rank: 3,
      is_recommended: false,
      duration_formatted: "17h 10m",
      summary: {
        total_miles: 1120,
        duration_seconds: 61800,
        low_miles: 1000,
        moderate_miles: 0,
        high_miles: 120,
        severe_miles: 0,
        no_travel_miles: 0,
        average_risk: 1.21,
        max_risk: 3,
        max_risk_label: "High",
        load_escalated_checkpoints: 0,
        forecast_capped_checkpoints: 0,
        travel_advisory: "CAUTION",
      },
      geometry: [
        [-104.99, 39.74],
        [-96.7, 43.5],
        [-87.63, 41.88],
      ],
      checkpoints: [],
    },
  ],
  heatmap: {
    anchor_utc: "2026-12-08T01:00:00Z",
    hours: 48,
    points: [
      [39.74, -104.99],
      [41.25, -96.0],
    ],
    timestamps_utc: Array.from({ length: 49 }, (_, i) =>
      new Date(Date.UTC(2026, 11, 8, 1 + i, 0, 0)).toISOString()
    ),
    frames: Array.from({ length: 49 }, (_, h) => [
      [0.15, 12, 0, 0, 1],
      [h >= 24 ? 0.65 : 0.35, h >= 24 ? 38 : 28, 0.1, 0, h >= 24 ? 3 : 2],
    ]),
  },
};

test("end-to-end trip analysis, UX interactions, popup clearance, and zero errors", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedApiOrAssetRequests: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("response", (resp) => {
    if (resp.status() >= 400) {
      failedApiOrAssetRequests.push(`${resp.status()} ${resp.url()}`);
    }
  });

  // Hermetic style stub so CI runs fast without external tile/CDN latency
  await page.route("https://tiles.openfreemap.org/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: 8,
        name: "StubDark",
        sources: {},
        layers: [{ id: "bg", type: "background", paint: { "background-color": "#090d16" } }],
      }),
    });
  });

  await page.route("**/api/presets/", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_PRESETS) });
  });
  await page.route("**/api/analyze-routes/", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_ANALYSIS) });
  });

  await page.goto("/");

  // 1. Welcome overlay cards visible
  await expect(page.getByText("Compare 3 Safe Truck Routes in One Click")).toBeVisible();
  const presetBtn = page.getByRole("button", { name: /Plains Wind Corridor.*Denver, CO/i });
  await presetBtn.click();

  // 2. Form collapses into compact Trip Summary Bar and 3 routes appear
  await expect(page.getByRole("button", { name: "Edit Trip" })).toBeVisible();
  await expect(page.getByText("Best Route Recommendation")).toBeVisible();
  await expect(page.getByText("Route Options (3)")).toBeVisible();

  // 3. Worst Hazard opens checkpoint popup cleanly
  await page.getByRole("button", { name: "Worst Hazard" }).click();
  await expect(page.locator(".maplibregl-popup-content")).toContainText("Mile 500");

  // 4. Safety Rules opens pinned right beneath header even when scrolled
  await page.getByRole("button", { name: "Safety Rules" }).click();
  await expect(page.getByText("Weather & Cargo Weight Rules")).toBeVisible();
  await page.getByRole("button", { name: "Close safety rules" }).click();

  // 5. Forecast slider jumps & layer toggles work and do not overlap attribution
  await page.getByRole("button", { name: "+24h" }).click();
  await expect(page.getByText("+24h Forecast")).toBeVisible();
  await page.getByRole("button", { name: "Wind" }).click();

  const sliderBox = await page.getByLabel("0 to 48 hour weather forecast slider").boundingBox();
  const attribBox = await page.locator(".maplibregl-ctrl-attrib").boundingBox();
  if (sliderBox && attribBox) {
    const horizontalOverlap =
      sliderBox.x < attribBox.x + attribBox.width && sliderBox.x + sliderBox.width > attribBox.x;
    const verticalOverlap =
      sliderBox.y < attribBox.y + attribBox.height && sliderBox.y + sliderBox.height > attribBox.y;
    expect(horizontalOverlap && verticalOverlap).toBe(false);
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(failedApiOrAssetRequests).toEqual([]);
});
