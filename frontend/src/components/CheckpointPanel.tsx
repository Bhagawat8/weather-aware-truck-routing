import { useState } from "react";
import { AlertCircle, CloudRain, CloudSnow, Crosshair, Wind } from "lucide-react";
import type { CheckpointData, RouteOption } from "../types/routing";
import { RISK_META, formatIsoClock } from "../utils/format";

interface CheckpointPanelProps {
  route: RouteOption;
  selectedCheckpointIndex: number | null;
  onSelectCheckpoint: (cp: CheckpointData) => void;
}

export function CheckpointPanel({
  route,
  selectedCheckpointIndex,
  onSelectCheckpoint,
}: CheckpointPanelProps) {
  const [onlyElevated, setOnlyElevated] = useState(false);

  const elevatedCount = route.checkpoints.filter((c) => c.overall_risk >= 2).length;
  const visibleCheckpoints = onlyElevated
    ? route.checkpoints.filter((c) => c.overall_risk >= 2)
    : route.checkpoints;

  const jumpToWorstHazard = () => {
    const worst = route.checkpoints.reduce<CheckpointData | null>((best, cp) => {
      if (!best || cp.overall_risk > best.overall_risk) return cp;
      return best;
    }, null);
    if (worst) onSelectCheckpoint(worst);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Checkpoints ({visibleCheckpoints.length}/{route.checkpoints.length})
        </div>
        <div className="flex items-center gap-1.5">
          {elevatedCount > 0 && (
            <button
              type="button"
              onClick={jumpToWorstHazard}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 transition hover:bg-amber-500/20"
            >
              <Crosshair className="h-3 w-3" />
              <span>Worst Hazard</span>
            </button>
          )}
          <div className="flex rounded-md border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setOnlyElevated(false)}
              className={`rounded px-2 py-0.5 font-medium transition ${
                !onlyElevated ? "bg-slate-700 text-slate-100" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setOnlyElevated(true)}
              className={`rounded px-2 py-0.5 font-medium transition ${
                onlyElevated ? "bg-amber-500/25 text-amber-200" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Mod+ Only
            </button>
          </div>
        </div>
      </div>

      {visibleCheckpoints.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-center text-xs text-slate-400">
          No checkpoints at Moderate risk or higher on {route.name}.
        </div>
      ) : (
        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1 custom-scrollbar">
          {visibleCheckpoints.map((cp) => {
            const meta = RISK_META[cp.overall_risk];
            const isSelected = selectedCheckpointIndex === cp.index;

            return (
              <button
                key={cp.index}
                type="button"
                onClick={() => onSelectCheckpoint(cp)}
                className={`w-full rounded-lg border p-2.5 text-left transition ${
                  isSelected
                    ? "border-cyan-400/70 bg-slate-800"
                    : "border-slate-800/90 bg-slate-900/65 hover:border-slate-700 hover:bg-slate-800/45"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-200">
                      Mi {cp.mile.toFixed(0)}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatIsoClock(cp.eta_iso)}
                    </span>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                  >
                    {meta.label}
                  </span>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-300">
                  <span className="inline-flex items-center gap-1" title="Sustained wind (gusts)">
                    <Wind className="h-3 w-3 text-sky-400" />
                    {cp.wind_mph.toFixed(1)} mph
                    <span className="text-slate-500">({cp.wind_gusts_mph.toFixed(0)}g)</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <CloudRain className="h-3 w-3 text-blue-400" />
                    {cp.rain_in_hr.toFixed(2)} in/h
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <CloudSnow className="h-3 w-3 text-indigo-300" />
                    {cp.snow_in_hr.toFixed(2)} in/h
                  </span>
                </div>

                {cp.load_escalated && cp.escalation_reason && (
                  <div className="mt-1.5 flex items-start gap-1 text-[10px] text-amber-300">
                    <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span>{cp.escalation_reason}</span>
                  </div>
                )}
                {cp.forecast_capped && (
                  <div className="mt-1 text-[10px] text-sky-300">
                    Forecast capped at 16-day weather horizon
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
