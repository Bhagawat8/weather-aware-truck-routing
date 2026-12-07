import type { RiskTierNumber } from "../types/routing";

export const RISK_META: Record<
  RiskTierNumber,
  {
    label: string;
    color: string;
    bgClass: string;
    textClass: string;
    borderClass: string;
  }
> = {
  1: {
    label: "Low",
    color: "#22c55e",
    bgClass: "bg-emerald-500/15",
    textClass: "text-emerald-300",
    borderClass: "border-emerald-500/35",
  },
  2: {
    label: "Moderate",
    color: "#eab308",
    bgClass: "bg-yellow-500/15",
    textClass: "text-yellow-300",
    borderClass: "border-yellow-500/35",
  },
  3: {
    label: "High",
    color: "#f97316",
    bgClass: "bg-orange-500/15",
    textClass: "text-orange-300",
    borderClass: "border-orange-500/35",
  },
  4: {
    label: "Severe",
    color: "#ef4444",
    bgClass: "bg-red-500/15",
    textClass: "text-red-300",
    borderClass: "border-red-500/40",
  },
  5: {
    label: "No Travel",
    color: "#d946ef",
    bgClass: "bg-fuchsia-500/20",
    textClass: "text-fuchsia-300",
    borderClass: "border-fuchsia-500/50",
  },
};

export function formatIsoClock(isoString: string): string {
  // Parse explicit offset or Z cleanly while preserving local wall-clock timestamp when offset present
  const match = isoString.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/
  );
  if (match) {
    const [, year, month, day, hourStr, minStr] = match;
    const hourNum = Number(hourStr);
    const ampm = hourNum >= 12 ? "PM" : "AM";
    const h12 = hourNum % 12 === 0 ? 12 : hourNum % 12;
    const d = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const weekday = d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
    const monName = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
    return `${weekday}, ${monName} ${Number(day)} · ${h12}:${minStr} ${ampm}`;
  }
  return isoString;
}

export function formatUtcOffset(offsetSeconds: number, timezoneName: string): string {
  const sign = offsetSeconds >= 0 ? "+" : "-";
  const absMins = Math.abs(offsetSeconds) / 60;
  const hrs = Math.floor(absMins / 60);
  const mins = absMins % 60;
  const offsetLabel = mins === 0 ? `UTC${sign}${hrs}` : `UTC${sign}${hrs}:${String(mins).padStart(2, "0")}`;
  return `${timezoneName} (${offsetLabel})`;
}

export function formatSliderTimestamp(
  utcIso: string,
  originOffsetSeconds: number
): string {
  const ms = Date.parse(utcIso);
  if (Number.isNaN(ms)) return utcIso;
  const shifted = new Date(ms + originOffsetSeconds * 1000);
  const weekday = shifted.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const month = shifted.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  const day = shifted.getUTCDate();
  const h = shifted.getUTCHours();
  const m = String(shifted.getUTCMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${weekday}, ${month} ${day} · ${h12}:${m} ${ampm}`;
}

export function getDefaultLocalDateTimeInput(): string {
  const now = new Date();
  // Round up to next top-of-hour for realistic departure planning
  now.setMinutes(0, 0, 0);
  now.setHours(now.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(
    now.getHours()
  )}:${pad(now.getMinutes())}`;
}
