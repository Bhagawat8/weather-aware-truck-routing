export type SampleInterval = 10 | 25 | 50;

export type RiskTierNumber = 1 | 2 | 3 | 4 | 5;

export type HeatmapLayerMode = "risk" | "wind" | "rain" | "snow";

export interface GeoPoint {
  label: string;
  lat: number;
  lon: number;
  subtitle?: string;
}

export interface PresetCorridor {
  id: string;
  title: string;
  subtitle: string;
  origin: GeoPoint;
  destination: GeoPoint;
  default_load_lb: number;
}

export interface CheckpointData {
  index: number;
  mile: number;
  segment_miles: number;
  lat: number;
  lon: number;
  eta_iso: string;
  elapsed_seconds: number;
  wind_mph: number;
  wind_gusts_mph: number;
  rain_in_hr: number;
  snow_in_hr: number;
  temperature_f: number | null;
  base_risk: RiskTierNumber;
  base_risk_label: string;
  overall_risk: RiskTierNumber;
  overall_risk_label: string;
  overall_risk_slug: string;
  load_escalated: boolean;
  escalation_reason: string | null;
  dominant_factors: string[];
  forecast_capped?: boolean;
}

export interface RouteSummary {
  total_miles: number;
  duration_seconds: number;
  low_miles: number;
  moderate_miles: number;
  high_miles: number;
  severe_miles: number;
  no_travel_miles: number;
  average_risk: number;
  max_risk: RiskTierNumber;
  max_risk_label: string;
  load_escalated_checkpoints: number;
  forecast_capped_checkpoints?: number;
  travel_advisory: "SAFE" | "CAUTION" | "HIGH_RISK" | "DO_NOT_TRAVEL";
}

export interface RouteOption {
  route_id: string;
  name: string;
  source: string;
  rank: number;
  is_recommended: boolean;
  duration_formatted: string;
  summary: RouteSummary;
  geometry: [number, number][]; // [lon, lat]
  checkpoints: CheckpointData[];
}

export interface HeatmapTimeline {
  anchor_utc: string;
  hours: number;
  points: [number, number][]; // [lat, lon]
  timestamps_utc: string[];
  // [risk_intensity, wind_mph, rain_in_hr, snow_in_hr, risk_level]
  frames: [number, number, number, number, number][][];
}

export interface AnalyzeRoutesPayload {
  origin?: string;
  destination?: string;
  origin_point?: GeoPoint;
  destination_point?: GeoPoint;
  departure_time: string;
  load_weight_lb: number;
  sample_interval_miles: SampleInterval;
}

export interface AnalyzeRoutesResponse {
  trip: {
    origin: GeoPoint;
    destination: GeoPoint;
    departure_local_iso: string;
    departure_utc_iso: string;
    origin_timezone: string;
    origin_utc_offset_seconds: number;
    load_weight_lb: number;
    sample_interval_miles: SampleInterval;
  };
  recommendation: {
    recommended_route_id: string;
    recommended_route_name: string;
    reason: string;
    departure_tip: string | null;
    has_no_travel_warning: boolean;
    has_forecast_cap_warning?: boolean;
  };
  routes: RouteOption[];
  heatmap: HeatmapTimeline;
}
