import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap, type Popup } from "maplibre-gl";
import { Eye, EyeOff, Maximize2, Moon, Sparkles, Sun } from "lucide-react";
import type {
  AnalyzeRoutesResponse,
  CheckpointData,
  HeatmapLayerMode,
  PresetCorridor,
  RiskTierNumber,
} from "../types/routing";
import { RISK_META, formatIsoClock } from "../utils/format";
import { buildRiskColoredSegments } from "../utils/routeSegments";

interface MapViewProps {
  analysis: AnalyzeRoutesResponse | null;
  loading?: boolean;
  presets?: PresetCorridor[];
  selectedRouteId: string;
  hoveredRouteId?: string | null;
  selectedCheckpoint: CheckpointData | null;
  hourIndex: number;
  layerMode: HeatmapLayerMode;
  onSelectRoute: (routeId: string) => void;
  onSelectCheckpoint: (cp: CheckpointData | null) => void;
  onSelectPreset?: (preset: PresetCorridor) => void;
}

const TILE_STYLES = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  light: "https://tiles.openfreemap.org/styles/positron",
};

const HEATMAP_RAMPS: Record<HeatmapLayerMode, unknown[]> = {
  risk: [
    "interpolate",
    ["linear"],
    ["heatmap-density"],
    0.0, "rgba(0, 0, 0, 0)",
    0.15, "rgba(16, 185, 129, 0.35)",
    0.35, "rgba(234, 179, 8, 0.55)",
    0.58, "rgba(249, 115, 22, 0.72)",
    0.8, "rgba(239, 68, 68, 0.85)",
    1.0, "rgba(217, 70, 239, 0.95)",
  ],
  wind: [
    "interpolate",
    ["linear"],
    ["heatmap-density"],
    0.0, "rgba(0, 0, 0, 0)",
    0.2, "rgba(56, 189, 248, 0.35)",
    0.45, "rgba(34, 211, 238, 0.55)",
    0.68, "rgba(251, 191, 36, 0.75)",
    0.85, "rgba(249, 115, 22, 0.88)",
    1.0, "rgba(239, 68, 68, 0.95)",
  ],
  rain: [
    "interpolate",
    ["linear"],
    ["heatmap-density"],
    0.0, "rgba(0, 0, 0, 0)",
    0.2, "rgba(96, 165, 250, 0.35)",
    0.45, "rgba(59, 130, 246, 0.58)",
    0.72, "rgba(37, 99, 235, 0.78)",
    1.0, "rgba(139, 92, 246, 0.92)",
  ],
  snow: [
    "interpolate",
    ["linear"],
    ["heatmap-density"],
    0.0, "rgba(0, 0, 0, 0)",
    0.2, "rgba(224, 242, 254, 0.40)",
    0.5, "rgba(125, 211, 252, 0.62)",
    0.78, "rgba(99, 102, 241, 0.80)",
    1.0, "rgba(192, 132, 252, 0.94)",
  ],
};

function computePointWeight(
  row: [number, number, number, number, number],
  mode: HeatmapLayerMode
): number {
  const [riskIntensity, windMph, rainInHr, snowInHr] = row;
  if (mode === "wind") {
    return windMph <= 4 ? 0 : Math.min(1, windMph / 58);
  }
  if (mode === "rain") {
    return rainInHr <= 0.005 ? 0 : Math.min(1, 0.14 + (rainInHr / 1.0) * 0.86);
  }
  if (mode === "snow") {
    return snowInHr <= 0.01 ? 0 : Math.min(1, 0.14 + (snowInHr / 3.0) * 0.86);
  }
  return riskIntensity;
}

function buildCheckpointPopupElement(cp: CheckpointData): HTMLElement {
  const meta = RISK_META[cp.overall_risk];
  const root = document.createElement("div");
  root.style.minWidth = "215px";
  root.style.fontFamily = "Inter, sans-serif";

  const header = document.createElement("div");
  header.style.display = "flex";
  header.style.alignItems = "center";
  header.style.justifyContent = "space-between";
  header.style.gap = "10px";
  header.style.paddingRight = "22px";
  header.style.marginBottom = "4px";

  const title = document.createElement("span");
  title.style.fontWeight = "700";
  title.style.fontSize = "13px";
  title.textContent = `Mile ${cp.mile.toFixed(0)}`;

  const badge = document.createElement("span");
  badge.style.padding = "2px 8px";
  badge.style.borderRadius = "999px";
  badge.style.fontSize = "11px";
  badge.style.fontWeight = "600";
  badge.style.background = `${meta.color}25`;
  badge.style.color = meta.color;
  badge.style.border = `1px solid ${meta.color}70`;
  badge.textContent = meta.label;

  header.append(title, badge);
  root.appendChild(header);

  const sub = document.createElement("div");
  sub.style.fontSize = "11px";
  sub.style.color = "#94a3b8";
  sub.style.marginBottom = "6px";
  sub.textContent = `ETA: ${formatIsoClock(cp.eta_iso)} • ${cp.segment_miles.toFixed(1)} mi span`;
  root.appendChild(sub);

  const grid = document.createElement("div");
  grid.style.display = "grid";
  grid.style.gridTemplateColumns = "1fr 1fr";
  grid.style.gap = "4px";
  grid.style.fontSize = "11px";
  grid.style.fontFamily = "JetBrains Mono, monospace";

  const metrics: [string, string][] = [
    ["Wind", `${cp.wind_mph.toFixed(1)} mph`],
    ["Gusts", `${cp.wind_gusts_mph.toFixed(0)} mph`],
    ["Rain", `${cp.rain_in_hr.toFixed(2)} in/h`],
    ["Snow", `${cp.snow_in_hr.toFixed(2)} in/h`],
  ];
  for (const [label, val] of metrics) {
    const cell = document.createElement("div");
    cell.textContent = `${label}: `;
    const strong = document.createElement("b");
    strong.textContent = val;
    cell.appendChild(strong);
    grid.appendChild(cell);
  }
  root.appendChild(grid);

  if (cp.load_escalated && cp.escalation_reason) {
    const box = document.createElement("div");
    box.style.marginTop = "6px";
    box.style.padding = "4px 6px";
    box.style.borderRadius = "6px";
    box.style.background = "rgba(245,158,11,0.16)";
    box.style.border = "1px solid rgba(245,158,11,0.4)";
    box.style.color = "#fcd34d";
    box.style.fontSize = "11px";
    box.textContent = cp.escalation_reason;
    root.appendChild(box);
  }

  if (cp.forecast_capped) {
    const capNote = document.createElement("div");
    capNote.style.marginTop = "6px";
    capNote.style.padding = "3px 6px";
    capNote.style.borderRadius = "6px";
    capNote.style.background = "rgba(56,189,248,0.14)";
    capNote.style.border = "1px solid rgba(56,189,248,0.35)";
    capNote.style.color = "#bae6fd";
    capNote.style.fontSize = "10px";
    capNote.textContent = "Forecast capped at max 16-day weather horizon.";
    root.appendChild(capNote);
  }

  return root;
}

export function MapView({
  analysis,
  loading = false,
  presets = [],
  selectedRouteId,
  hoveredRouteId = null,
  selectedCheckpoint,
  hourIndex,
  layerMode,
  onSelectRoute,
  onSelectCheckpoint,
  onSelectPreset,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const hoverPopupRef = useRef<Popup | null>(null);
  const loadedThemeRef = useRef<"dark" | "light">("dark");
  const lastFittedAnalysisRef = useRef<AnalyzeRoutesResponse | null>(null);
  const [styleLoaded, setStyleLoaded] = useState(false);
  const [mapTheme, setMapTheme] = useState<"dark" | "light">("dark");
  const [showCheckpoints, setShowCheckpoints] = useState(true);
  const [mapHoveredRouteId, setMapHoveredRouteId] = useState<string | null>(null);
  const activeHoverRouteId = hoveredRouteId || mapHoveredRouteId;

  const selectedRoute = useMemo(() => {
    if (!analysis) return null;
    return analysis.routes.find((r) => r.route_id === selectedRouteId) || analysis.routes[0] || null;
  }, [analysis, selectedRouteId]);

  // Keep latest callbacks in refs for MapLibre event handlers
  const callbacksRef = useRef({ onSelectRoute, onSelectCheckpoint, analysis, selectedRoute });
  callbacksRef.current = { onSelectRoute, onSelectCheckpoint, analysis, selectedRoute };

  // Build static GeoJSON for routes, endpoints, and checkpoints
  const routesGeoJson = useMemo(() => {
    if (!analysis) {
      return { type: "FeatureCollection" as const, features: [] };
    }
    // Render unselected routes underneath, selected route on top
    const ordered = [...analysis.routes].sort((a, b) =>
      a.route_id === selectedRouteId ? 1 : b.route_id === selectedRouteId ? -1 : b.rank - a.rank
    );
    return {
      type: "FeatureCollection" as const,
      features: ordered.map((r) => ({
        type: "Feature" as const,
        properties: {
          route_id: r.route_id,
          name: r.name,
          duration: r.duration_formatted,
          miles: r.summary.total_miles,
          max_risk_label: r.summary.max_risk_label,
          is_selected: r.route_id === selectedRouteId ? 1 : 0,
          is_hovered: r.route_id === activeHoverRouteId ? 1 : 0,
          is_recommended: r.is_recommended ? 1 : 0,
          max_risk: r.summary.max_risk,
          rank: r.rank,
        },
        geometry: {
          type: "LineString" as const,
          coordinates: r.geometry,
        },
      })),
    };
  }, [analysis, selectedRouteId, activeHoverRouteId]);

  const selectedSegmentsGeoJson = useMemo(() => {
    if (!selectedRoute) {
      return { type: "FeatureCollection" as const, features: [] };
    }
    return {
      type: "FeatureCollection" as const,
      features: buildRiskColoredSegments(selectedRoute),
    };
  }, [selectedRoute]);

  const checkpointsGeoJson = useMemo(() => {
    if (!selectedRoute) {
      return { type: "FeatureCollection" as const, features: [] };
    }
    return {
      type: "FeatureCollection" as const,
      features: selectedRoute.checkpoints.map((cp) => ({
        type: "Feature" as const,
        properties: {
          index: cp.index,
          risk: cp.overall_risk,
          color: RISK_META[cp.overall_risk].color,
          escalated: cp.load_escalated ? 1 : 0,
        },
        geometry: {
          type: "Point" as const,
          coordinates: [cp.lon, cp.lat],
        },
      })),
    };
  }, [selectedRoute]);

  const endpointsGeoJson = useMemo(() => {
    if (!analysis) {
      return { type: "FeatureCollection" as const, features: [] };
    }
    return {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          properties: { role: "A", label: analysis.trip.origin.label },
          geometry: {
            type: "Point" as const,
            coordinates: [analysis.trip.origin.lon, analysis.trip.origin.lat],
          },
        },
        {
          type: "Feature" as const,
          properties: { role: "B", label: analysis.trip.destination.label },
          geometry: {
            type: "Point" as const,
            coordinates: [analysis.trip.destination.lon, analysis.trip.destination.lat],
          },
        },
      ],
    };
  }, [analysis]);

  const heatmapGeoJson = useMemo(() => {
    if (!analysis) {
      return { type: "FeatureCollection" as const, features: [] };
    }
    const frame = analysis.heatmap.frames[hourIndex] || [];
    const pts = analysis.heatmap.points;
    const features = [];
    for (let i = 0; i < pts.length; i++) {
      const row = frame[i];
      if (!row) continue;
      const weight = computePointWeight(row, layerMode);
      if (weight <= 0.005) continue;
      features.push({
        type: "Feature" as const,
        properties: { weight },
        geometry: {
          type: "Point" as const,
          coordinates: [pts[i][1], pts[i][0]],
        },
      });
    }
    return { type: "FeatureCollection" as const, features };
  }, [analysis, hourIndex, layerMode]);

  // Initialize MapLibre instance
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: TILE_STYLES[mapTheme],
      center: [-96.5, 39.5],
      zoom: 3.8,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    const setupLayers = () => {
      if (!map.getSource("corridor-heatmap")) {
        map.addSource("corridor-heatmap", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "corridor-heatmap-layer",
          type: "heatmap",
          source: "corridor-heatmap",
          paint: {
            "heatmap-weight": ["get", "weight"],
            "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 3, 1.15, 6, 1.45, 9, 1.85, 12, 2.2],
            "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 3, 24, 5, 42, 7, 68, 9, 105, 12, 160],
            "heatmap-opacity": 0.78,
            "heatmap-color": HEATMAP_RAMPS[layerMode] as maplibregl.ExpressionSpecification,
          },
        });
      }

      if (!map.getSource("routes-source")) {
        map.addSource("routes-source", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        // Dark halo under routes
        map.addLayer({
          id: "routes-casing",
          type: "line",
          source: "routes-source",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#020617",
            "line-width": [
              "case",
              ["==", ["get", "is_selected"], 1], 9,
              ["==", ["get", "is_hovered"], 1], 7.5,
              5,
            ],
            "line-opacity": [
              "case",
              ["==", ["get", "is_selected"], 1], 0.9,
              ["==", ["get", "is_hovered"], 1], 0.85,
              0.45,
            ],
          },
        });
        // Route stroke (highlights hovered route cleanly; selected route overlays risk-colored segments)
        map.addLayer({
          id: "routes-line",
          type: "line",
          source: "routes-source",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": [
              "case",
              ["==", ["get", "is_selected"], 1],
              "#10b981",
              ["==", ["get", "is_hovered"], 1],
              "#38bdf8",
              "#64748b",
            ],
            "line-width": [
              "case",
              ["==", ["get", "is_selected"], 1], 4.5,
              ["==", ["get", "is_hovered"], 1], 4.25,
              2.75,
            ],
            "line-opacity": [
              "case",
              ["==", ["get", "is_selected"], 1], 0.25,
              ["==", ["get", "is_hovered"], 1], 0.95,
              0.7,
            ],
          },
        });
      }

      if (!map.getSource("selected-segments-source")) {
        map.addSource("selected-segments-source", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "selected-segments-line",
          type: "line",
          source: "selected-segments-source",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": 4.75,
            "line-opacity": 0.96,
          },
        });
      }

      if (!map.getSource("checkpoints-source")) {
        map.addSource("checkpoints-source", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "checkpoints-circle",
          type: "circle",
          source: "checkpoints-source",
          paint: {
            // Keep calm (risk=1) markers sleek so highway lines stay uncluttered; highlight Moderate+ hazards
            "circle-radius": [
              "interpolate",
              ["linear"],
              ["zoom"],
              3, ["case", [">=", ["get", "risk"], 2], 6.5, 3.0],
              7, ["case", [">=", ["get", "risk"], 2], 8.5, 4.5],
            ],
            "circle-color": ["get", "color"],
            "circle-stroke-color": [
              "case",
              ["==", ["get", "escalated"], 1],
              "#fef08a",
              "#0f172a",
            ],
            "circle-stroke-width": [
              "case",
              ["==", ["get", "escalated"], 1], 2.5,
              [">=", ["get", "risk"], 2], 1.75,
              1.0,
            ],
          },
        });
      }

      if (!map.getSource("endpoints-source")) {
        map.addSource("endpoints-source", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "endpoints-circle",
          type: "circle",
          source: "endpoints-source",
          paint: {
            "circle-radius": 9,
            "circle-color": ["case", ["==", ["get", "role"], "A"], "#10b981", "#f43f5e"],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 2.5,
          },
        });
        map.addLayer({
          id: "endpoints-label",
          type: "symbol",
          source: "endpoints-source",
          layout: {
            "text-field": ["get", "role"],
            "text-size": 11,
            // Single-font array prevents comma-joined glyph 404s on OpenFreeMap
            "text-font": ["Noto Sans Bold"],
          },
          paint: {
            "text-color": "#ffffff",
          },
        });
      }

      setStyleLoaded(true);
    };

    map.on("style.load", setupLayers);
    map.on("styleimagemissing", (e) => {
      if (!map.hasImage(e.id)) {
        map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) });
      }
    });

    map.on("click", "routes-line", (e) => {
      // Do not steal clicks meant for overlapping checkpoint markers
      const checkpointHits = map.queryRenderedFeatures(e.point, {
        layers: ["checkpoints-circle"],
      });
      if (checkpointHits.length > 0) return;

      const feat = e.features?.[0];
      const rid = feat?.properties?.route_id;
      if (typeof rid === "string") {
        callbacksRef.current.onSelectRoute(rid);
      }
    });

    map.on("click", "checkpoints-circle", (e) => {
      const feat = e.features?.[0];
      const idx = feat?.properties?.index;
      const route = callbacksRef.current.selectedRoute;
      if (typeof idx === "number" && route) {
        const cp = route.checkpoints.find((c) => c.index === idx);
        if (cp) {
          callbacksRef.current.onSelectCheckpoint(cp);
        }
      }
    });

    map.on("mousemove", "routes-line", (e) => {
      map.getCanvas().style.cursor = "pointer";
      const feat = e.features?.[0];
      const props = feat?.properties;
      if (!props || typeof props.route_id !== "string") return;
      setMapHoveredRouteId(props.route_id);

      hoverPopupRef.current?.remove();
      const box = document.createElement("div");
      box.style.fontSize = "11px";
      box.style.fontFamily = "Inter, sans-serif";
      const title = document.createElement("div");
      title.style.fontWeight = "700";
      title.textContent = `#${props.rank} ${props.name}`;
      const meta = document.createElement("div");
      meta.style.color = "#cbd5e1";
      meta.textContent = `${Number(props.miles).toFixed(0)} mi · ${props.duration} · Max ${props.max_risk_label}`;
      box.append(title, meta);

      hoverPopupRef.current = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 10,
      })
        .setLngLat(e.lngLat)
        .setDOMContent(box)
        .addTo(map);
    });
    map.on("mouseleave", "routes-line", () => {
      map.getCanvas().style.cursor = "";
      setMapHoveredRouteId(null);
      hoverPopupRef.current?.remove();
      hoverPopupRef.current = null;
    });
    map.on("mouseenter", "checkpoints-circle", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "checkpoints-circle", () => {
      map.getCanvas().style.cursor = "";
    });

    mapRef.current = map;
    loadedThemeRef.current = mapTheme;

    return () => {
      popupRef.current?.remove();
      hoverPopupRef.current?.remove();
      map.remove();
      mapRef.current = null;
      setStyleLoaded(false);
    };
  }, []);

  // Theme switch (strict comparison prevents StrictMode double-mount setStyle warning)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || loadedThemeRef.current === mapTheme) return;
    loadedThemeRef.current = mapTheme;
    setStyleLoaded(false);
    map.setStyle(TILE_STYLES[mapTheme]);
  }, [mapTheme]);

  // Sync GeoJSON data sources
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    (map.getSource("routes-source") as GeoJSONSource | undefined)?.setData(routesGeoJson);
    (map.getSource("selected-segments-source") as GeoJSONSource | undefined)?.setData(
      selectedSegmentsGeoJson
    );
    (map.getSource("checkpoints-source") as GeoJSONSource | undefined)?.setData(checkpointsGeoJson);
    (map.getSource("endpoints-source") as GeoJSONSource | undefined)?.setData(endpointsGeoJson);
  }, [styleLoaded, routesGeoJson, selectedSegmentsGeoJson, checkpointsGeoJson, endpointsGeoJson]);

  // Sync Heatmap data & ramp on slider scrub (zero React tree churn inside map)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    (map.getSource("corridor-heatmap") as GeoJSONSource | undefined)?.setData(heatmapGeoJson);
    if (map.getLayer("corridor-heatmap-layer")) {
      map.setPaintProperty(
        "corridor-heatmap-layer",
        "heatmap-color",
        HEATMAP_RAMPS[layerMode] as maplibregl.ExpressionSpecification
      );
    }
  }, [styleLoaded, heatmapGeoJson, layerMode]);

  // Toggle checkpoint layer visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded || !map.getLayer("checkpoints-circle")) return;
    map.setLayoutProperty(
      "checkpoints-circle",
      "visibility",
      showCheckpoints ? "visible" : "none"
    );
  }, [styleLoaded, showCheckpoints]);

  // Fit bounds when a new trip analysis arrives
  const fitBounds = () => {
    const map = mapRef.current;
    if (!map || !analysis) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const r of analysis.routes) {
      for (const [lon, lat] of r.geometry) {
        bounds.extend([lon, lat]);
      }
    }
    if (!bounds.isEmpty()) {
      map.fitBounds(bounds, { padding: { top: 65, bottom: 165, left: 45, right: 45 }, duration: 750 });
    }
  };

  useEffect(() => {
    if (styleLoaded && analysis && lastFittedAnalysisRef.current !== analysis) {
      lastFittedAnalysisRef.current = analysis;
      fitBounds();
    }
  }, [analysis, styleLoaded]);

  // Open MapLibre popup & pan cleanly when a checkpoint is clicked
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    popupRef.current?.remove();
    if (!selectedCheckpoint) return;

    const popup = new maplibregl.Popup({ offset: 12, closeOnClick: false })
      .setLngLat([selectedCheckpoint.lon, selectedCheckpoint.lat])
      .setDOMContent(buildCheckpointPopupElement(selectedCheckpoint))
      .addTo(map);
    popup.on("close", () => onSelectCheckpoint(null));
    popupRef.current = popup;
    map.easeTo({ center: [selectedCheckpoint.lon, selectedCheckpoint.lat], duration: 450 });
  }, [selectedCheckpoint, styleLoaded]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-Right Map Legend & Utility Controls */}
      <div className="pointer-events-none absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-950/88 p-1.5 shadow-xl backdrop-blur">
          {analysis && (
            <button
              type="button"
              onClick={fitBounds}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800"
              title="Fit all 3 routes"
            >
              <Maximize2 className="h-3.5 w-3.5 text-cyan-400" />
              <span>Fit Routes</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCheckpoints((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800"
            title="Toggle checkpoints"
          >
            {showCheckpoints ? (
              <Eye className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <EyeOff className="h-3.5 w-3.5 text-slate-500" />
            )}
            <span>Checkpoints</span>
          </button>
          <button
            type="button"
            onClick={() => setMapTheme((t) => (t === "dark" ? "light" : "dark"))}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800"
            title="Switch map theme"
          >
            {mapTheme === "dark" ? (
              <Sun className="h-3.5 w-3.5 text-amber-300" />
            ) : (
              <Moon className="h-3.5 w-3.5 text-indigo-300" />
            )}
            <span>{mapTheme === "dark" ? "Light" : "Dark"}</span>
          </button>
        </div>

        <div className="pointer-events-auto rounded-xl border border-slate-700/80 bg-slate-950/88 px-3 py-2 shadow-xl backdrop-blur">
          <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span>Weather Risk Legend</span>
            <span className="font-normal normal-case text-slate-500">Route + Dots</span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
            {([1, 2, 3, 4, 5] as RiskTierNumber[]).map((tier) => (
              <span key={tier} className="inline-flex items-center gap-1 text-slate-200">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: RISK_META[tier].color }}
                />
                <span>{RISK_META[tier].label}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Empty State / Initial Loading Overlay Before First Query */}
      {!analysis && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="pointer-events-auto max-w-lg rounded-2xl border border-slate-700/80 bg-slate-950/92 p-6 text-center shadow-2xl backdrop-blur-md">
            <div className="mx-auto mb-2 inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-semibold text-cyan-300 ring-1 ring-cyan-500/35">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Weather-Aware Truck Dispatch</span>
            </div>
            <h2 className="text-lg font-bold text-slate-100">
              {loading
                ? "Analyzing 3 Routes & Corridor Weather..."
                : "Compare 3 Safe Truck Routes in One Click"}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              {loading
                ? "Fetching Valhalla/OSRM truck paths and hourly Open-Meteo forecasts along every checkpoint."
                : "Pick a popular freight corridor below or enter your own route on the left to check ETA weather hazards, cargo wind rules, and the 0–48h corridor heatmap."}
            </p>
            {!loading && presets.length > 0 && onSelectPreset && (
              <div className="mt-4 grid grid-cols-1 gap-2 text-left sm:grid-cols-2">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onSelectPreset(p)}
                    className="rounded-xl border border-slate-800 bg-slate-900/90 p-3 transition hover:border-cyan-500/60 hover:bg-slate-800/80"
                  >
                    <div className="text-xs font-semibold text-slate-100">{p.title}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">{p.subtitle}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
