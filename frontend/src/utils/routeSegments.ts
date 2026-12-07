import type { RiskTierNumber, RouteOption } from "../types/routing";
import { RISK_META } from "./format";

export interface RiskSegmentFeature {
  type: "Feature";
  properties: {
    route_id: string;
    risk: RiskTierNumber;
    color: string;
  };
  geometry: {
    type: "LineString";
    coordinates: [number, number][];
  };
}

const EARTH_RADIUS_MILES = 3958.7613;

function haversineMiles(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dPhi = toRad(lat2 - lat1);
  const dLam = toRad(lon2 - lon1);
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLam / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function sliceLineBetweenMiles(
  coords: [number, number][],
  cumMiles: number[],
  startMile: number,
  endMile: number
): [number, number][] {
  if (coords.length < 2 || endMile <= startMile) return [];
  const sliced: [number, number][] = [];

  const interpolateAt = (target: number): [number, number] => {
    if (target <= cumMiles[0]) return coords[0];
    const last = coords.length - 1;
    if (target >= cumMiles[last]) return coords[last];
    for (let i = 0; i < last; i++) {
      const m0 = cumMiles[i];
      const m1 = cumMiles[i + 1];
      if (target <= m1) {
        const frac = m1 > m0 ? (target - m0) / (m1 - m0) : 0;
        return [
          coords[i][0] + frac * (coords[i + 1][0] - coords[i][0]),
          coords[i][1] + frac * (coords[i + 1][1] - coords[i][1]),
        ];
      }
    }
    return coords[last];
  };

  sliced.push(interpolateAt(startMile));
  for (let i = 0; i < coords.length; i++) {
    if (cumMiles[i] > startMile && cumMiles[i] < endMile) {
      sliced.push(coords[i]);
    }
  }
  sliced.push(interpolateAt(endMile));
  return sliced;
}

/**
 * Partition a route polyline into contiguous LineString spans colored by checkpoint risk tier.
 * Adjacent checkpoints with identical risk tiers are merged to minimize GeoJSON feature count.
 */
export function buildRiskColoredSegments(route: RouteOption): RiskSegmentFeature[] {
  const coords = route.geometry;
  const cps = route.checkpoints;
  if (coords.length < 2 || cps.length === 0) return [];

  const rawCum: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    const d = haversineMiles(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    rawCum.push(rawCum[i - 1] + d);
  }
  const rawTotal = rawCum[rawCum.length - 1];
  const totalMiles = route.summary.total_miles > 0 ? route.summary.total_miles : rawTotal;
  const scale = rawTotal > 0 ? totalMiles / rawTotal : 1;
  const cumMiles = rawCum.map((m) => m * scale);

  const mergedSpans: { start: number; end: number; risk: RiskTierNumber }[] = [];
  for (let i = 0; i < cps.length; i++) {
    const left = i === 0 ? 0 : (cps[i - 1].mile + cps[i].mile) / 2;
    const right = i === cps.length - 1 ? totalMiles : (cps[i].mile + cps[i + 1].mile) / 2;
    const risk = cps[i].overall_risk;

    const prev = mergedSpans[mergedSpans.length - 1];
    if (prev && prev.risk === risk) {
      prev.end = right;
    } else {
      mergedSpans.push({ start: left, end: right, risk });
    }
  }

  const features: RiskSegmentFeature[] = [];
  for (const span of mergedSpans) {
    const segCoords = sliceLineBetweenMiles(coords, cumMiles, span.start, span.end);
    if (segCoords.length < 2) continue;
    features.push({
      type: "Feature",
      properties: {
        route_id: route.route_id,
        risk: span.risk,
        color: RISK_META[span.risk].color,
      },
      geometry: {
        type: "LineString",
        coordinates: segCoords,
      },
    });
  }
  return features;
}
