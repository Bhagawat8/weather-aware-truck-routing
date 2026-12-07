import type {
  AnalyzeRoutesPayload,
  AnalyzeRoutesResponse,
  GeoPoint,
  PresetCorridor,
} from "../types/routing";

export function normalizeApiBase(raw: string | undefined): string {
  const cleaned = (raw || "").trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  const withScheme =
    cleaned.startsWith("http://") || cleaned.startsWith("https://")
      ? cleaned
      : `https://${cleaned}`;
  try {
    const parsed = new URL(withScheme);
    // Render `property: host` injects bare service name without `.onrender.com`; append it safely
    if (!parsed.hostname.includes(".") && parsed.hostname !== "localhost") {
      parsed.hostname = `${parsed.hostname}.onrender.com`;
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return withScheme;
  }
}

const API_BASE = normalizeApiBase(import.meta.env.VITE_API_BASE_URL);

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
