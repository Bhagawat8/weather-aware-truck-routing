import type {
  AnalyzeRoutesPayload,
  AnalyzeRoutesResponse,
  GeoPoint,
  PresetCorridor,
} from "../types/routing";

const rawApiBase = (import.meta.env.VITE_API_BASE_URL || "").trim().replace(/\/+$/, "");
const API_BASE =
  rawApiBase && !rawApiBase.startsWith("http://") && !rawApiBase.startsWith("https://")
    ? `https://${rawApiBase}`
    : rawApiBase;

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE}${path}`;
  const resp = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const errBody = await resp.json();
      if (typeof errBody?.detail === "string") {
        message = errBody.detail;
      } else if (errBody && typeof errBody === "object") {
        const firstVal = Object.values(errBody)[0];
        if (Array.isArray(firstVal) && typeof firstVal[0] === "string") {
          message = firstVal[0];
        }
      }
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(message);
  }
  return resp.json() as Promise<T>;
}

export async function fetchPresets(): Promise<PresetCorridor[]> {
  const data = await requestJson<{ presets: PresetCorridor[] }>("/api/presets/");
  return data.presets;
}

export async function searchGeocode(query: string): Promise<GeoPoint[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const data = await requestJson<{ results: GeoPoint[] }>(
    `/api/geocode/?q=${encodeURIComponent(q)}`
  );
  return data.results;
}

export async function analyzeRoutes(
  payload: AnalyzeRoutesPayload,
  signal?: AbortSignal
): Promise<AnalyzeRoutesResponse> {
  return requestJson<AnalyzeRoutesResponse>("/api/analyze-routes/", {
    method: "POST",
    body: JSON.stringify(payload),
    signal,
  });
}
