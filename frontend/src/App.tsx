import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Pencil,
  ShieldCheck,
  Truck,
  X,
} from "lucide-react";
import { analyzeRoutes, fetchPresets } from "./api/client";
import { CheckpointPanel } from "./components/CheckpointPanel";
import { ForecastSlider } from "./components/ForecastSlider";
import { MapView } from "./components/MapView";
import { RouteCards } from "./components/RouteCards";
import { TripForm } from "./components/TripForm";
import type {
  AnalyzeRoutesResponse,
  CheckpointData,
  GeoPoint,
  HeatmapLayerMode,
  PresetCorridor,
  SampleInterval,
} from "./types/routing";
import {
  formatIsoClock,
  formatUtcOffset,
  getDefaultLocalDateTimeInput,
} from "./utils/format";

function shortPlaceName(label: string): string {
  const parts = label.split(",").map((s) => s.trim());
  return parts.length >= 2 ? `${parts[0]}, ${parts[1]}` : label;
}

export function App() {
  const defaultDeparture = useMemo(() => getDefaultLocalDateTimeInput(), []);
  const [presets, setPresets] = useState<PresetCorridor[]>([]);
  const [analysis, setAnalysis] = useState<AnalyzeRoutesResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string>("");
  const [hoveredRouteId, setHoveredRouteId] = useState<string | null>(null);
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<CheckpointData | null>(null);
  const [hourIndex, setHourIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [layerMode, setLayerMode] = useState<HeatmapLayerMode>("risk");
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [isFormExpanded, setIsFormExpanded] = useState(true);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fetchPresets()
      .then(setPresets)
      .catch(() => {
        // Non-blocking: presets are optional convenience shortcuts
      });
  }, []);

  // Playback loop for 0-48h forecast slider
  useEffect(() => {
    if (!isPlaying || !analysis) return;
    const maxHours = analysis.heatmap.hours;
    const id = window.setInterval(() => {
      setHourIndex((prev) => (prev >= maxHours ? 0 : prev + 1));
    }, 360);
    return () => window.clearInterval(id);
  }, [isPlaying, analysis]);

  // Progressive stage feedback while awaiting external routing/weather APIs
  useEffect(() => {
    if (!loading) {
      setLoadingStage("");
      return;
    }
    setLoadingStage("Generating 3 truck route options...");
    const t1 = window.setTimeout(
      () => setLoadingStage("Sampling ETA weather checkpoints..."),
      2500
    );
    const t2 = window.setTimeout(
      () => setLoadingStage("Building 0–48h corridor heatmap..."),
      6000
    );
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [loading]);

  const selectedRoute = useMemo(() => {
    if (!analysis) return null;
    return analysis.routes.find((r) => r.route_id === selectedRouteId) || analysis.routes[0] || null;
  }, [analysis, selectedRouteId]);

  const handleCancel = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setLoading(false);
  };

  const handleAnalyze = async (params: {
    originText: string;
    destinationText: string;
    originPoint?: GeoPoint;
    destinationPoint?: GeoPoint;
    departureTime: string;
    loadWeightLb: number;
    sampleInterval: SampleInterval;
  }) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError(null);
    setIsPlaying(false);
    setSelectedCheckpoint(null);

    try {
      const res = await analyzeRoutes(
        {
          origin: params.originText,
          destination: params.destinationText,
          origin_point: params.originPoint,
          destination_point: params.destinationPoint,
          departure_time: params.departureTime,
          load_weight_lb: params.loadWeightLb,
          sample_interval_miles: params.sampleInterval,
        },
        controller.signal
      );
      if (controller.signal.aborted) return;
      setAnalysis(res);
      setSelectedRouteId(res.recommendation.recommended_route_id);
      setHourIndex(0);
      setIsFormExpanded(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to evaluate routes.");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setLoading(false);
      }
    }
  };

  const handleSelectPresetFromWelcome = (preset: PresetCorridor) => {
    void handleAnalyze({
      originText: preset.origin.label,
      destinationText: preset.destination.label,
      originPoint: preset.origin,
      destinationPoint: preset.destination,
      departureTime: defaultDeparture,
      loadWeightLb: preset.default_load_lb,
      sampleInterval: 25,
    });
  };

  const handleSelectRoute = (routeId: string) => {
    if (routeId === selectedRouteId) return;
    setSelectedRouteId(routeId);
    setSelectedCheckpoint(null);
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100 lg:flex-row">
      {/* Left Dispatch Sidebar */}
      <aside className="flex h-[52vh] w-full shrink-0 flex-col border-b border-slate-800/90 bg-slate-950/95 lg:h-full lg:w-[440px] lg:border-b-0 lg:border-r">
        {/* Header */}
        <header className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-emerald-500 text-slate-950 shadow-lg shadow-cyan-500/20">
              <Truck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-100">
                SpotterRoute Dispatch
              </h1>
              <p className="text-[11px] text-slate-400">
                Weather-Aware Truck Routing
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowRules((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-700 hover:text-slate-100"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-cyan-400" />
            <span>Safety Rules</span>
            {showRules ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        </header>

        {/* Pinned Safety Rules Drawer (always visible regardless of sidebar scroll) */}
        {showRules && (
          <div className="border-b border-slate-800 bg-slate-900/95 px-4 py-3 text-[11px] text-slate-300 shadow-lg">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-semibold text-slate-100">
                Weather &amp; Cargo Weight Rules
              </span>
              <button
                type="button"
                onClick={() => setShowRules(false)}
                aria-label="Close safety rules"
                className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1 font-mono text-[10px]">
              <div>Wind: &lt;25 Low | 25–34 Mod | 35–44 High | 45–54 Sev | &gt;=55 No Travel</div>
              <div>Rain: &lt;0.10 | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | &gt;1.00 in/hr</div>
              <div>Snow: &lt;0.5 | 0.5–1.0 | 1.0–2.0 | 2.0–3.0 | &gt;3.0 in/hr</div>
            </div>
            <div className="mt-1.5 border-t border-slate-800 pt-1.5 text-[10px] text-amber-300">
              Load Rules: &gt;=55 mph -&gt; No Travel (all loads) | 45–54 mph &amp; &gt;30k lb -&gt; No
              Travel | 35–44 mph &amp; &gt;40k lb -&gt; Severe
            </div>
          </div>
        )}

        {/* Scrollable Controls + Analysis */}
        <div className="flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5 custom-scrollbar">

          {/* Compact Editable Trip Summary Bar when results are loaded & form collapsed */}
          {analysis && !isFormExpanded ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-slate-100">
                    {shortPlaceName(analysis.trip.origin.label)} -&gt;{" "}
                    {shortPlaceName(analysis.trip.destination.label)}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                    <span>{formatIsoClock(analysis.trip.departure_local_iso)}</span>
                    <span>•</span>
                    <span className="font-mono text-slate-300">
                      {analysis.trip.load_weight_lb.toLocaleString()} lb
                    </span>
                    <span>•</span>
                    <span className="font-mono text-cyan-300">
                      {analysis.trip.sample_interval_miles} mi step
                    </span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    {formatUtcOffset(
                      analysis.trip.origin_utc_offset_seconds,
                      analysis.trip.origin_timezone
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsFormExpanded(true)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/90 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-300"
                >
                  <Pencil className="h-3 w-3" />
                  <span>Edit Trip</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {analysis && (
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Edit Trip Parameters
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsFormExpanded(false)}
                    className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300"
                  >
                    Hide Form
                  </button>
                </div>
              )}
              <TripForm
                presets={presets}
                loading={loading}
                loadingStage={loadingStage}
                onCancel={handleCancel}
                onSubmit={handleAnalyze}
                defaultDepartureTime={defaultDeparture}
              />
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/35 p-3 text-xs text-red-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {analysis && (
            <>
              <RouteCards
                routes={analysis.routes}
                selectedRouteId={selectedRoute?.route_id || ""}
                recommendationReason={analysis.recommendation.reason}
                departureTip={analysis.recommendation.departure_tip}
                hasNoTravelWarning={analysis.recommendation.has_no_travel_warning}
                hasForecastCapWarning={analysis.recommendation.has_forecast_cap_warning}
                onSelectRoute={handleSelectRoute}
                onHoverRoute={setHoveredRouteId}
              />

              {selectedRoute && (
                <CheckpointPanel
                  route={selectedRoute}
                  selectedCheckpointIndex={selectedCheckpoint?.index ?? null}
                  onSelectCheckpoint={(cp) => setSelectedCheckpoint(cp)}
                />
              )}
            </>
          )}
        </div>
      </aside>

      {/* Right Full-Bleed Map + 0-48h Heatmap Slider */}
      <main className="relative flex-1 overflow-hidden">
        <MapView
          analysis={analysis}
          loading={loading}
          presets={presets}
          selectedRouteId={selectedRoute?.route_id || ""}
          hoveredRouteId={hoveredRouteId}
          selectedCheckpoint={selectedCheckpoint}
          hourIndex={hourIndex}
          layerMode={layerMode}
          onSelectRoute={handleSelectRoute}
          onSelectCheckpoint={setSelectedCheckpoint}
          onSelectPreset={handleSelectPresetFromWelcome}
        />

        {analysis && (
          <div className="pointer-events-none absolute inset-x-3 bottom-10 z-20 sm:inset-x-6 sm:bottom-11">
            <ForecastSlider
              heatmap={analysis.heatmap}
              originOffsetSeconds={analysis.trip.origin_utc_offset_seconds}
              hourIndex={hourIndex}
              isPlaying={isPlaying}
              layerMode={layerMode}
              onChangeHour={(h) => {
                setIsPlaying(false);
                setHourIndex(h);
              }}
              onTogglePlay={() => setIsPlaying((p) => !p)}
              onChangeLayerMode={setLayerMode}
            />
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
