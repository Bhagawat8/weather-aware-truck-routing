import { useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  CalendarClock,
  Check,
  Compass,
  Loader2,
  MapPin,
  Navigation,
  Scale,
  Sparkles,
  X,
} from "lucide-react";
import { searchGeocode } from "../api/client";
import type { GeoPoint, PresetCorridor, SampleInterval } from "../types/routing";

interface TripFormProps {
  presets: PresetCorridor[];
  loading: boolean;
  loadingStage?: string;
  onCancel?: () => void;
  onSubmit: (params: {
    originText: string;
    destinationText: string;
    originPoint?: GeoPoint;
    destinationPoint?: GeoPoint;
    departureTime: string;
    loadWeightLb: number;
    sampleInterval: SampleInterval;
  }) => void;
  defaultDepartureTime: string;
}

interface AutocompleteFieldProps {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  selectedPoint?: GeoPoint;
  icon: "origin" | "destination";
  onChangeText: (val: string) => void;
  onSelectPoint: (pt: GeoPoint) => void;
}

function AutocompleteField({
  id,
  label,
  placeholder,
  value,
  selectedPoint,
  icon,
  onChangeText,
  onSelectPoint,
}: AutocompleteFieldProps) {
  const [suggestions, setSuggestions] = useState<GeoPoint[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  useEffect(() => {
    if (selectedPoint && selectedPoint.label === value) {
      setSuggestions([]);
      return;
    }
    const q = value.trim();
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await searchGeocode(q);
        setSuggestions(res);
        setOpen(res.length > 0);
      } catch {
        setSuggestions([]);
      } finally {
        setSearching(false);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [value, selectedPoint]);

  return (
    <div ref={containerRef} className="relative">
      <label
        htmlFor={id}
        className="mb-1 flex items-center justify-between text-xs font-medium text-slate-300"
      >
        <span>{label}</span>
        {selectedPoint && (
          <span
            title={`${selectedPoint.lat.toFixed(4)}, ${selectedPoint.lon.toFixed(4)}`}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
          >
            <Check className="h-2.5 w-2.5" />
            Ready
          </span>
        )}
      </label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">
          {icon === "origin" ? (
            <Compass className="h-4 w-4 text-emerald-400" />
          ) : (
            <MapPin className="h-4 w-4 text-rose-400" />
          )}
        </span>
        <input
          id={id}
          type="text"
          value={value}
          onChange={(e) => onChangeText(e.target.value)}
          onFocus={() => {
            if (suggestions.length > 0) setOpen(true);
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full rounded-xl border border-slate-700/80 bg-slate-900/90 py-2.5 pl-9 pr-8 text-sm text-slate-100 placeholder-slate-500 transition focus:border-cyan-500 focus:outline-none focus:ring-2 focus:ring-cyan-500/20"
        />
        {searching && (
          <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-slate-400" />
        )}
      </div>

      {open && suggestions.length > 0 && (
        <ul className="absolute z-40 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-slate-700 bg-slate-900/98 py-1 shadow-2xl backdrop-blur">
          {suggestions.map((pt, i) => (
            <li key={`${pt.label}-${i}`}>
              <button
                type="button"
                onClick={() => {
                  onSelectPoint(pt);
                  setOpen(false);
                }}
                className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition hover:bg-slate-800"
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <div className="min-w-0">
                  <div className="truncate font-medium text-slate-100">{pt.label}</div>
                  {pt.subtitle && (
                    <div className="truncate text-[10px] text-slate-400">{pt.subtitle}</div>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TripForm({
  presets,
  loading,
  loadingStage,
  onCancel,
  onSubmit,
  defaultDepartureTime,
}: TripFormProps) {
  const [originText, setOriginText] = useState("Denver, Colorado, United States");
  const [destinationText, setDestinationText] = useState("Chicago, Illinois, United States");
  const [originPoint, setOriginPoint] = useState<GeoPoint | undefined>({
    label: "Denver, Colorado, United States",
    lat: 39.7392,
    lon: -104.9903,
  });
  const [destinationPoint, setDestinationPoint] = useState<GeoPoint | undefined>({
    label: "Chicago, Illinois, United States",
    lat: 41.8781,
    lon: -87.6298,
  });
  const [departureTime, setDepartureTime] = useState(defaultDepartureTime);
  const [loadWeight, setLoadWeight] = useState("42000");
  const [sampleInterval, setSampleInterval] = useState<SampleInterval>(25);

  const numericWeight = Math.max(0, Number(loadWeight) || 0);

  const handleSwap = () => {
    setOriginText(destinationText);
    setDestinationText(originText);
    setOriginPoint(destinationPoint);
    setDestinationPoint(originPoint);
  };

  const applyPreset = (preset: PresetCorridor) => {
    setOriginText(preset.origin.label);
    setOriginPoint(preset.origin);
    setDestinationText(preset.destination.label);
    setDestinationPoint(preset.destination);
    setLoadWeight(String(preset.default_load_lb));
    onSubmit({
      originText: preset.origin.label,
      destinationText: preset.destination.label,
      originPoint: preset.origin,
      destinationPoint: preset.destination,
      departureTime,
      loadWeightLb: preset.default_load_lb,
      sampleInterval,
    });
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit({
      originText,
      destinationText,
      originPoint,
      destinationPoint,
      departureTime,
      loadWeightLb: numericWeight,
      sampleInterval,
    });
  };

  const loadHelperText =
    numericWeight > 40000
      ? "Heavy load (>40k lb): 35+ mph winds escalate to Severe; 45+ mph -> No Travel"
      : numericWeight > 30000
      ? "Mid-heavy load (>30k lb): 45+ mph winds escalate to No Travel"
      : "Standard load: standard thresholds apply (>=55 mph -> No Travel)";

  return (
    <form onSubmit={handleFormSubmit} className="space-y-3.5">
      {presets.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
            <Sparkles className="h-3 w-3 text-cyan-400" />
            <span>Try a sample freight corridor</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={loading}
                onClick={() => applyPreset(p)}
                title={p.subtitle}
                className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-cyan-500/60 hover:bg-slate-800 disabled:opacity-50"
              >
                {p.title}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <AutocompleteField
          id="origin-input"
          label="Starting Point"
          placeholder="Enter city, address, or lat, lon"
          value={originText}
          selectedPoint={originPoint}
          icon="origin"
          onChangeText={(val) => {
            setOriginText(val);
            setOriginPoint(undefined);
          }}
          onSelectPoint={(pt) => {
            setOriginText(pt.label);
            setOriginPoint(pt);
          }}
        />

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleSwap}
            title="Swap origin and destination"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-300"
          >
            <ArrowUpDown className="h-3 w-3" />
            <span>Swap</span>
          </button>
        </div>

        <AutocompleteField
          id="destination-input"
          label="Destination"
          placeholder="Enter destination city or address"
          value={destinationText}
          selectedPoint={destinationPoint}
          icon="destination"
          onChangeText={(val) => {
            setDestinationText(val);
            setDestinationPoint(undefined);
          }}
          onSelectPoint={(pt) => {
            setDestinationText(pt.label);
            setDestinationPoint(pt);
          }}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="departure-input"
            className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-300"
          >
            <CalendarClock className="h-3.5 w-3.5 text-cyan-400" />
            <span>Departure Time</span>
          </label>
          <input
            id="departure-input"
            type="datetime-local"
            value={departureTime}
            onChange={(e) => setDepartureTime(e.target.value)}
            required
            className="w-full rounded-xl border border-slate-700/80 bg-slate-900/90 px-2.5 py-2 text-xs text-slate-100 transition focus:border-cyan-500 focus:outline-none focus:ring-2 focus:ring-cyan-500/20"
          />
        </div>

        <div>
          <label
            htmlFor="load-weight-input"
            className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-300"
          >
            <Scale className="h-3.5 w-3.5 text-cyan-400" />
            <span>Cargo Weight (lb)</span>
          </label>
          <input
            id="load-weight-input"
            type="number"
            min={0}
            max={150000}
            step={500}
            value={loadWeight}
            onChange={(e) => setLoadWeight(e.target.value)}
            required
            className="w-full rounded-xl border border-slate-700/80 bg-slate-900/90 px-2.5 py-2 font-mono text-xs text-slate-100 transition focus:border-cyan-500 focus:outline-none focus:ring-2 focus:ring-cyan-500/20"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {[
            { w: 18000, label: "18k Light" },
            { w: 35000, label: "35k Mid" },
            { w: 44000, label: "44k Heavy" },
          ].map(({ w, label }) => (
            <button
              key={w}
              type="button"
              onClick={() => setLoadWeight(String(w))}
              className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                numericWeight === w
                  ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/50"
                  : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-0.5">
          <span className="px-1.5 text-[10px] font-medium text-slate-400">
            Check every
          </span>
          {([10, 25, 50] as SampleInterval[]).map((interval) => (
            <button
              key={interval}
              type="button"
              onClick={() => setSampleInterval(interval)}
              className={`rounded-lg px-2 py-1 font-mono text-[11px] font-semibold transition ${
                sampleInterval === interval
                  ? "bg-cyan-500 text-slate-950 shadow-sm"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              {interval} mi
            </button>
          ))}
        </div>
      </div>

      <p className="text-[11px] text-slate-400">{loadHelperText}</p>

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={loading}
          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-65"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span className="truncate">{loadingStage || "Finding Safest Routes..."}</span>
            </>
          ) : (
            <>
              <Navigation className="h-4 w-4" />
              <span>Find Safest Routes</span>
            </>
          )}
        </button>

        {loading && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            title="Cancel route evaluation"
            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-rose-500/60 hover:text-rose-300"
          >
            <X className="h-3.5 w-3.5" />
            <span>Cancel</span>
          </button>
        )}
      </div>
    </form>
  );
}
