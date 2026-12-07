import { CloudRain, CloudSnow, Flame, Pause, Play, Wind } from "lucide-react";
import type { HeatmapLayerMode, HeatmapTimeline, RiskTierNumber } from "../types/routing";
import { RISK_META, formatSliderTimestamp } from "../utils/format";

interface ForecastSliderProps {
  heatmap: HeatmapTimeline;
  originOffsetSeconds: number;
  hourIndex: number;
  isPlaying: boolean;
  layerMode: HeatmapLayerMode;
  onChangeHour: (hour: number) => void;
  onTogglePlay: () => void;
  onChangeLayerMode: (mode: HeatmapLayerMode) => void;
}

const MODE_OPTIONS: { id: HeatmapLayerMode; label: string; icon: typeof Flame }[] = [
  { id: "risk", label: "Risk", icon: Flame },
  { id: "wind", label: "Wind", icon: Wind },
  { id: "rain", label: "Rain", icon: CloudRain },
  { id: "snow", label: "Snow", icon: CloudSnow },
];

export function ForecastSlider({
  heatmap,
  originOffsetSeconds,
  hourIndex,
  isPlaying,
  layerMode,
  onChangeHour,
  onTogglePlay,
  onChangeLayerMode,
}: ForecastSliderProps) {
  const frame = heatmap.frames[hourIndex] || [];
  let maxWind = 0;
  let maxRain = 0;
  let maxSnow = 0;
  let maxRiskTier: RiskTierNumber = 1;

  for (const row of frame) {
    if (row[1] > maxWind) maxWind = row[1];
    if (row[2] > maxRain) maxRain = row[2];
    if (row[3] > maxSnow) maxSnow = row[3];
    if (row[4] > maxRiskTier) maxRiskTier = row[4] as RiskTierNumber;
  }

  const maxRiskMeta = RISK_META[maxRiskTier];
  const timestampUtc = heatmap.timestamps_utc[hourIndex] || heatmap.anchor_utc;
  const conditionHeadline =
    maxRiskTier >= 5
      ? "Do Not Travel Hazard"
      : maxRiskTier === 4
      ? "Severe Weather"
      : maxRiskTier === 3
      ? "High Advisory"
      : maxRiskTier === 2
      ? "Moderate Watch"
      : "Calm Conditions";

  return (
    <div className="pointer-events-auto mx-auto w-full max-w-2xl rounded-2xl border border-slate-700/80 bg-slate-950/92 px-4 py-3 shadow-2xl backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onTogglePlay}
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500 text-slate-950 shadow-sm transition hover:bg-cyan-400"
            title={isPlaying ? "Pause forecast playback" : "Animate 0-48h forecast"}
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
          </button>

          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-bold text-cyan-300">
                +{hourIndex}h Forecast
              </span>
              <span className="text-xs font-medium text-slate-200">
                {formatSliderTimestamp(timestampUtc, originOffsetSeconds)}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${maxRiskMeta.bgClass} ${maxRiskMeta.textClass} ${maxRiskMeta.borderClass}`}
              >
                {conditionHeadline}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2.5 font-mono text-[10px] text-slate-400">
              <span>Peak Wind {maxWind.toFixed(0)} mph</span>
              <span>Rain {maxRain.toFixed(2)} in/h</span>
              <span>Snow {maxSnow.toFixed(2)} in/h</span>
            </div>
          </div>
        </div>

        {/* Layer Switcher */}
        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5">
          {MODE_OPTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeLayerMode(id)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                layerMode === id
                  ? "bg-slate-700 text-slate-100 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="h-3 w-3" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 0-48h Scrubber */}
      <div className="mt-2.5">
        <input
          type="range"
          min={0}
          max={heatmap.hours}
          step={1}
          value={hourIndex}
          onChange={(e) => onChangeHour(Number(e.target.value))}
          aria-label="0 to 48 hour weather forecast slider"
          className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-slate-800 accent-cyan-400"
        />
        <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-400">
          {[0, 12, 24, 36, 48].map((tick) => (
            <button
              key={tick}
              type="button"
              onClick={() => onChangeHour(tick)}
              className={`rounded px-1 py-0.5 transition hover:bg-slate-800 hover:text-cyan-300 ${
                hourIndex === tick ? "font-bold text-cyan-300" : ""
              }`}
            >
              {tick === 0 ? "+0h (Dep)" : `+${tick}h`}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
