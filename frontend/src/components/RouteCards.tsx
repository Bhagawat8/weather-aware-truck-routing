import { AlertTriangle, Award, Clock, Info, OctagonAlert, Route as RouteIcon, ShieldAlert, ShieldCheck } from "lucide-react";
import type { RouteOption } from "../types/routing";

interface RouteCardsProps {
  routes: RouteOption[];
  selectedRouteId: string;
  recommendationReason: string;
  departureTip: string | null;
  hasNoTravelWarning: boolean;
  hasForecastCapWarning?: boolean;
  onSelectRoute: (routeId: string) => void;
  onHoverRoute?: (routeId: string | null) => void;
}

const ADVISORY_BADGE = {
  SAFE: {
    label: "Clear Corridor",
    classes: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
  },
  CAUTION: {
    label: "Moderate / High Watch",
    classes: "bg-amber-500/15 text-amber-300 border-amber-500/35",
  },
  HIGH_RISK: {
    label: "Severe Weather Alert",
    classes: "bg-red-500/15 text-red-300 border-red-500/40",
  },
  DO_NOT_TRAVEL: {
    label: "No Travel Hazard",
    classes: "bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/50",
  },
};

export function RouteCards({
  routes,
  selectedRouteId,
  recommendationReason,
  departureTip,
  hasNoTravelWarning,
  hasForecastCapWarning,
  onSelectRoute,
  onHoverRoute,
}: RouteCardsProps) {
  return (
    <div className="space-y-3">
      {/* Recommendation Summary Banner */}
      <div
        className={`rounded-xl border p-3 ${
          hasNoTravelWarning
            ? "border-fuchsia-500/50 bg-fuchsia-950/30"
            : "border-emerald-500/35 bg-emerald-950/25"
        }`}
      >
        <div className="flex items-start gap-2.5">
          {hasNoTravelWarning ? (
            <OctagonAlert className="mt-0.5 h-4 w-4 shrink-0 text-fuchsia-400" />
          ) : (
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          )}
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-slate-100">
              {hasNoTravelWarning ? "Travel Hold Recommended" : "Best Route Recommendation"}
            </div>
            <p className="leading-relaxed text-slate-300">{recommendationReason}</p>
            {departureTip && (
              <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-950/35 px-2.5 py-1.5 text-[11px] text-cyan-200">
                <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span>{departureTip}</span>
              </div>
            )}
            {hasForecastCapWarning && (
              <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-sky-500/30 bg-sky-950/35 px-2.5 py-1.5 text-[11px] text-sky-200">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span>
                  Some late-trip ETAs exceed the 16-day forecast horizon and are capped at the latest available hour.
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3 Route Options */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <span>Route Options ({routes.length})</span>
          <span className="font-normal normal-case text-slate-500">
            Click or hover to inspect on map
          </span>
        </div>

        {routes.map((route) => {
          const isSelected = route.route_id === selectedRouteId;
          const s = route.summary;
          const total = Math.max(s.total_miles, 0.01);
          const adv = ADVISORY_BADGE[s.travel_advisory];

          const pct = {
            low: (s.low_miles / total) * 100,
            moderate: (s.moderate_miles / total) * 100,
            high: (s.high_miles / total) * 100,
            severe: (s.severe_miles / total) * 100,
            noTravel: (s.no_travel_miles / total) * 100,
          };

          return (
            <button
              key={route.route_id}
              type="button"
              onClick={() => onSelectRoute(route.route_id)}
              onMouseEnter={() => onHoverRoute?.(route.route_id)}
              onMouseLeave={() => onHoverRoute?.(null)}
              className={`w-full rounded-xl border p-3 text-left transition ${
                isSelected
                  ? "border-cyan-400/80 bg-slate-800/90 shadow-lg shadow-cyan-500/10 ring-1 ring-cyan-400/40"
                  : "border-slate-800 bg-slate-900/75 hover:border-slate-700 hover:bg-slate-800/50"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[11px] font-bold text-slate-400">
                      #{route.rank}
                    </span>
                    {route.is_recommended && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/40">
                        <Award className="h-3 w-3" />
                        Recommended
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${adv.classes}`}
                    >
                      {adv.label}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold text-slate-100">
                    {route.name}
                  </div>
                </div>

                <div className="shrink-0 text-right">
                  <div className="font-mono text-sm font-bold text-slate-100">
                    {route.duration_formatted}
                  </div>
                  <div className="flex items-center justify-end gap-1 font-mono text-[11px] text-slate-400">
                    <RouteIcon className="h-3 w-3" />
                    <span>{s.total_miles.toFixed(0)} mi</span>
                  </div>
                </div>
              </div>

              {/* Risk Distribution Bar */}
              <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-slate-800">
                {pct.low > 0 && (
                  <div
                    style={{ width: `${pct.low}%` }}
                    className="bg-emerald-500"
                    title={`Low: ${s.low_miles.toFixed(1)} mi`}
                  />
                )}
                {pct.moderate > 0 && (
                  <div
                    style={{ width: `${pct.moderate}%` }}
                    className="bg-yellow-400"
                    title={`Moderate: ${s.moderate_miles.toFixed(1)} mi`}
                  />
                )}
                {pct.high > 0 && (
                  <div
                    style={{ width: `${pct.high}%` }}
                    className="bg-orange-500"
                    title={`High: ${s.high_miles.toFixed(1)} mi`}
                  />
                )}
                {pct.severe > 0 && (
                  <div
                    style={{ width: `${pct.severe}%` }}
                    className="bg-red-500"
                    title={`Severe: ${s.severe_miles.toFixed(1)} mi`}
                  />
                )}
                {pct.noTravel > 0 && (
                  <div
                    style={{ width: `${pct.noTravel}%` }}
                    className="bg-fuchsia-500"
                    title={`No Travel: ${s.no_travel_miles.toFixed(1)} mi`}
                  />
                )}
              </div>

              {/* Key Ranking Metrics */}
              <div className="mt-2.5 grid grid-cols-4 gap-1.5 text-center font-mono text-[10px]">
                <div className="rounded-md bg-slate-950/60 px-1.5 py-1">
                  <div className="text-slate-500">No Travel</div>
                  <div className={s.no_travel_miles > 0 ? "font-bold text-fuchsia-300" : "text-slate-300"}>
                    {s.no_travel_miles.toFixed(1)} mi
                  </div>
                </div>
                <div className="rounded-md bg-slate-950/60 px-1.5 py-1">
                  <div className="text-slate-500">Severe</div>
                  <div className={s.severe_miles > 0 ? "font-bold text-red-300" : "text-slate-300"}>
                    {s.severe_miles.toFixed(1)} mi
                  </div>
                </div>
                <div className="rounded-md bg-slate-950/60 px-1.5 py-1">
                  <div className="text-slate-500">High</div>
                  <div className={s.high_miles > 0 ? "font-bold text-orange-300" : "text-slate-300"}>
                    {s.high_miles.toFixed(1)} mi
                  </div>
                </div>
                <div className="rounded-md bg-slate-950/60 px-1.5 py-1">
                  <div className="text-slate-500">Avg Risk</div>
                  <div className="font-semibold text-cyan-300">{s.average_risk.toFixed(2)}</div>
                </div>
              </div>

              {s.load_escalated_checkpoints > 0 && (
                <div className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-300">
                  {s.travel_advisory === "DO_NOT_TRAVEL" ? (
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>
                    Load weight escalated {s.load_escalated_checkpoints} checkpoint
                    {s.load_escalated_checkpoints > 1 ? "s" : ""}
                  </span>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
