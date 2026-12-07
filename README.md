# Weather-Aware Truck Routing (`SpotterRoute Dispatch`)

A full-stack **React + TypeScript + MapLibre GL JS** and **Django + Django REST Framework** fleet dispatch platform that evaluates **3 distinct truck route options**, samples hourly weather forecasts at **10 / 25 / 50 mile** intervals aligned to **checkpoint ETAs**, enforces **weather and cargo load-weight safety rules**, recommends the optimal route balancing safety and travel time, and renders a **60fps 0–48 hour corridor weather heatmap**.

---

## Table of Contents

- [Project Specialties & Engineering Highlights](#project-specialties--engineering-highlights)
- [System Architecture & Request Lifecycle](#system-architecture--request-lifecycle)
- [Technology Stack & Free APIs](#technology-stack--free-apis)
- [Risk, Load-Weight & Recommendation Rules](#risk-load-weight--recommendation-rules)
- [Project Structure](#project-structure)
- [REST API Reference](#rest-api-reference)
- [Local Development](#local-development)
- [Testing, Linting & CI Pipeline](#testing-linting--ci-pipeline)
- [Environment Variables](#environment-variables)
- [Production Deployment](#production-deployment)

---

## Project Specialties & Engineering Highlights

### 1. Multi-Provider Truck Routing & Coastal/Lakefront 3-Route Synthesizer
- **Truck-Aware Routing:** Primary queries hit Valhalla (`costing: "truck"`, `alternatives: 2`) configured with Class-8 tractor-trailer physical dimensions (`4.11 m` height, `2.6 m` width, `21.6 m` length, and gross weight computed from cargo `lb` + `34,000 lb` tare).
- **Parallel Execution + Optional Enterprise Tier:** Valhalla, OSRM (`alternatives=3`), and optional Mapbox Directions (`MAPBOX_ACCESS_TOKEN`) execute concurrently via `ThreadPoolExecutor` to minimize cold-cache latency.
- **Two-Wave Asymmetric Detour Fallback:** When natural highway topology yields fewer than 3 distinct corridors (such as shoreline routes like `Buffalo, NY -> Cleveland, OH` bordered by Lake Erie), the router generates orthogonal waypoints at `35%`, `50%`, and `65%` chord positions (`±12%` to `±30%` lateral offsets) and applies a two-pass geometric similarity filter (`<=82%` overlap for primary corridors, relaxing to `<95%` for valid non-duplicate highway alternatives) while rejecting detours longer than `1.65x` the primary path.

### 2. Real Road-Speed ETA Profiling & Temporal Weather Interpolation
- **Maneuver-Level ETA Curves:** Rather than assuming uniform speed across an entire trip, the sampler maps Valhalla maneuver durations (`begin_shape_index` -> `end_shape_index`) and OSRM step durations onto cumulative Haversine polyline distances so each `10 / 25 / 50` mile checkpoint receives an accurate interstate/urban ETA.
- **Fractional-Hour Weather Blending:** Open-Meteo forecasts arrive on a UTC hourly grid (`wind_speed_10m`, `wind_gusts_10m`, stratiform `rain` + convective `showers`, `snowfall`, `temperature_2m`). Each checkpoint linearly interpolates weather metrics between its enclosing UTC hours (`floor(ETA)` and `ceil(ETA)`).
- **Origin Timezone Alignment & Horizon Guard:** Automatically resolves the origin's IANA timezone (`timezone=auto`) to interpret naive departure inputs and return local ETAs. Any checkpoint ETA beyond Open-Meteo's 16-day forecast horizon is explicitly flagged with `forecast_capped: true` and surfaced in both Route Cards and checkpoint popups.

### 3. Exact Voronoi Segment-Mile Accounting & Delay Advisor
- **Zero-Drift Mileage Partitioning:** Each checkpoint's weather classification is attributed across midpoint-Voronoi boundaries (`left = (mile[i-1] + mile[i]) / 2`, `right = (mile[i] + mile[i+1]) / 2`), guaranteeing `sum(tier_miles) == total_miles` across `Low`, `Moderate`, `High`, `Severe`, and `No Travel`.
- **Transparent Load-Escalation Explanations:** When cargo weight triggers a stricter tier (`35–44 mph` + `>40,000 lb`, or `45–54 mph` + `>30,000 lb`), the checkpoint records both `base_risk` and `overall_risk` plus a human-readable `escalation_reason`.
- **In-Memory Safer Departure Tip:** If the top-ranked route encounters `Severe` or `No Travel` weather at the requested departure hour, `trip_analyzer` re-evaluates `+3h`, `+6h`, `+12h`, `+18h`, `+24h`, and `+36h` departure shifts using the already-fetched hourly series (zero extra API calls) and surfaces an actionable delay tip when a safer departure window exists.

### 4. 60fps WebGL Corridor Heatmap & Risk-Colored Route Geometry
- **Precomputed 49-Frame Timeline (`0–48h`):** The backend builds a buffered corridor grid (`<=100` points) wrapping all 3 routes and precomputes all `49` hourly frames (`risk_intensity`, `wind_mph`, `rain_in_hr`, `snow_in_hr`, `risk_level`). Scrubbing or playing the `0–48h` slider updates MapLibre's WebGL `heatmap` source locally in `<2 ms` per frame with zero network requests.
- **Risk-Colored Polyline Slicing:** `buildRiskColoredSegments` partitions the selected route geometry into contiguous color-coded `LineString` segments matching checkpoint risk tiers and merges adjacent same-tier spans to minimize WebGL draw overhead.
- **Display Geometry Simplification:** Full-precision polylines are retained for mileage/ETA calculations on the server while display coordinates are simplified via iterative Ramer-Douglas-Peucker (`epsilon = 0.0004°`) to keep API payloads small and map panning smooth.
- **Interactive Dispatch UX:** Auto-collapsing **Trip Summary Bar** (`Edit Trip`) once routes load, hover-to-preview route highlighting, `Worst Hazard` jump button, clickable `+12h/+24h/+36h/+48h` timeline markers, `Risk / Wind / Rain / Snow` heatmap layer switches, `Dark / Light` basemap switcher, pinned `Safety Rules` drawer, XSS-safe DOM popup construction (`setDOMContent`), and `AbortController` request cancellation.

### 5. Cloud-Resilient Caching, Pooling & Coalescing
- **HTTP Pooling & Retry Backoff:** Thread-local `requests.Session` instances share keep-alive connections and gzip compression with fast fail-over timeouts (`(4s, 10s)` routing, `(4s, 12s)` weather).
- **Singleflight Request Coalescing:** Concurrent identical requests share one in-flight `Future` (`_INFLIGHT_ANALYSES`) instead of duplicating external provider calls.
- **Spatial Weather Bucketing & Bulk Cache:** Coordinates are quantized onto `0.08°` (~5.5 mi) NWP grid buckets and fetched/stored via `cache.get_many` / `cache.set_many`.
- **Memory-Safe Cache Tiering:** Uses `RedisCache` when `REDIS_URL` is configured, `DatabaseCache` when backed by PostgreSQL (`DATABASE_URL`), and fast `LocMemCache` on SQLite deployments (avoiding SQLite `fsync` stalls and fitting comfortably inside `512 MB` free-tier containers).

---

## System Architecture & Request Lifecycle

```mermaid
flowchart LR
    UI["React + MapLibre GL JS Frontend"] -->|"GET /api/geocode/"| API["Django + DRF API"]
    UI -->|"POST /api/analyze-routes/ (AbortSignal)"| API
    API -->|"Parallel Geocode"| GEO["Photon (Primary) + Nominatim (Fallback)"]
    API -->|"Singleflight + Parallel"| RT["Valhalla Truck + OSRM + Optional Mapbox"]
    API -->|"TZ + Bulk 0.08° Grid"| WX["Open-Meteo Hourly Forecast"]
    RT -->|"10/25/50 mi ETA Sampling"| RISK["Risk Engine & Load Rules"]
    WX -->|"Linear Time Interpolation"| RISK
    RISK -->|"Voronoi Miles + Ranking"| RESP["3 Ranked Routes + 49-Frame 0–48h Heatmap"]
    RESP -->|"60fps Local WebGL Update"| UI
```

---

## Technology Stack & Free APIs

All default external providers are **100% free and keyless**:

| Layer | Technology / Provider | Purpose |
|---|---|---|
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Vite 6 | Dispatch console UI, state management, production bundling |
| **Mapping & WebGL** | MapLibre GL JS 5 + **OpenFreeMap** (`dark` & `positron`) | Vector basemaps, WebGL `heatmap` layer, risk-colored route segments |
| **Backend** | Django, Django REST Framework, Gunicorn, WhiteNoise | REST endpoints, deterministic engines, static/SPA serving |
| **Truck Routing** | **Valhalla** (`valhalla1.openstreetmap.de`) + **OSRM** (`router.project-osrm.org`) + optional **Mapbox** | 3-route generation with maneuver-level speed curves |
| **Geocoding** | **Photon (Komoot)** + **Nominatim (OSM)** fallback | Typo-tolerant place autocomplete & coordinate lookup |
| **Weather** | **Open-Meteo** (`/v1/forecast`) | Hourly wind, gusts, rain + showers, snowfall, temp, and origin timezone |
| **Testing & CI** | pytest, pytest-django, Ruff, Vitest, Testing Library, Playwright, GitHub Actions | Unit, component, lint, and headless browser E2E verification |

---

## Risk, Load-Weight & Recommendation Rules

### Checkpoint Weather Thresholds

| Hazard | Low (1) | Moderate (2) | High (3) | Severe (4) | No Travel (5) |
|---|---|---|---|---|---|
| **Wind (`mph`)** | `< 25` | `25–34` (`[25, 35)`) | `35–44` (`[35, 45)`) | `45–54` (`[45, 55)`) | `>= 55` |
| **Rain (`in/hr`)** | `< 0.10` | `0.10–0.25` (`[0.10, 0.25)`) | `0.25–0.50` (`[0.25, 0.50)`) | `0.50–1.00` (`[0.50, 1.00]`) | `> 1.00` |
| **Snow (`in/hr`)** | `< 0.5` | `0.5–1.0` (`[0.5, 1.0)`) | `1.0–2.0` (`[1.0, 2.0)`) | `2.0–3.0` (`[2.0, 3.0]`) | `> 3.0` |

### Cargo Load-Weight Escalation Rules
- `>= 55 mph` wind -> **No Travel** for any cargo weight
- `45–54 mph` wind + `> 30,000 lb` cargo -> **No Travel** *(escalated from Severe)*
- `35–44 mph` wind + `> 40,000 lb` cargo -> **Severe** *(escalated from High)*

### Route Ranking Precedence
1. Fewest **No Travel** miles *(safety gate above all drivable corridors)*
2. Fewest **Severe** miles
3. Fewest **High** miles
4. Lowest distance-weighted **average risk** (`1.00–5.00`)
5. Shortest **travel time**

---

## Project Structure

```text
fullstack/
├── .github/workflows/
│   └── ci.yml                        # GitHub Actions CI (pytest, Vitest, Vite build, Playwright E2E)
├── backend/
│   ├── config/
│   │   ├── asgi.py
│   │   ├── settings.py               # Env-driven Django, CORS, Redis/DB/LocMem cache, WhiteNoise
│   │   ├── urls.py                   # API routes, favicon, and optional built-SPA root serving
│   │   └── wsgi.py
│   ├── routing_app/
│   │   ├── management/commands/
│   │   │   └── warm_presets.py       # `python manage.py warm_presets` cache warmer
│   │   ├── migrations/
│   │   │   ├── 0001_initial.py       # TripQueryLog table
│   │   │   └── 0002_create_cache_table.py
│   │   ├── services/
│   │   │   ├── geocoding.py          # Photon + Nominatim fallback & caching
│   │   │   ├── http_client.py        # Thread-local pooled HTTP sessions + retries
│   │   │   ├── recommender.py        # Voronoi segment-mile accounting, ranking & reasoning
│   │   │   ├── risk_engine.py        # Pure weather & load-weight classification engine
│   │   │   ├── routing.py            # Parallel Valhalla/OSRM/Mapbox + 3-route detour synthesizer
│   │   │   ├── trip_analyzer.py      # Singleflight pipeline, RDP simplification & delay tip
│   │   │   └── weather.py            # Open-Meteo batching, interpolation & 0–48h corridor grid
│   │   ├── tests/
│   │   │   ├── test_api_and_services.py
│   │   │   └── test_risk_and_recommender.py
│   │   ├── models.py                 # TripQueryLog audit model
│   │   ├── presets.py                # 4 curated North American freight corridors
│   │   ├── serializers.py            # DRF input validation
│   │   ├── urls.py
│   │   └── views.py                  # REST endpoints + built SPA serving
│   ├── .env.example
│   ├── Dockerfile
│   ├── manage.py
│   ├── Procfile
│   ├── pytest.ini
│   └── requirements.txt
├── frontend/
│   ├── e2e/
│   │   └── app.spec.ts               # Hermetic Playwright E2E UI & bounding-box test
│   ├── src/
│   │   ├── api/client.ts             # Typed fetch wrapper, AbortSignal & Render URL normalizer
│   │   ├── components/
│   │   │   ├── CheckpointPanel.tsx   # Elevated filter, Worst Hazard jump & ETA list
│   │   │   ├── ForecastSlider.tsx    # 0–48h playback, +12h/+24h/+48h ticks & layer modes
│   │   │   ├── MapView.tsx           # MapLibre WebGL heatmap, risk segments & DOM popups
│   │   │   ├── RouteCards.tsx        # Ranked route comparison cards & risk distribution bars
│   │   │   └── TripForm.tsx          # Autocomplete, departure time, load weight & 10/25/50 mi
│   │   ├── test/
│   │   │   ├── components.test.tsx
│   │   │   ├── routeSegments.test.ts
│   │   │   └── setup.ts
│   │   ├── types/routing.ts
│   │   ├── utils/
│   │   │   ├── format.ts             # Timezone, wall-clock & risk badge metadata
│   │   │   └── routeSegments.ts      # Polyline mileage slicer & risk-tier merger
│   │   ├── App.tsx
│   │   ├── index.css
│   │   └── main.tsx
│   ├── .env.example
│   ├── Dockerfile
│   ├── index.html
│   ├── nginx.conf
│   ├── package.json
│   ├── playwright.config.ts
│   ├── tsconfig.json
│   ├── vercel.json
│   ├── vite.config.ts
│   └── vitest.config.ts
├── docker-compose.yml
├── render.yaml
└── README.md
```

---

## REST API Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health/` | Liveness check returning `{"status": "ok", "service": "spotter-weather-truck-routing"}` |
| `GET` | `/api/presets/` | Returns 4 curated freight corridors (`Plains Wind Corridor`, `Great Lakes Snow Belt`, `Mountain Pass Run`, `Southern Storm Corridor`) |
| `GET` | `/api/geocode/?q=<query>` | Up to 6 matching places (`label`, `lat`, `lon`, `subtitle`); also accepts `"lat, lon"` directly |
| `POST` | `/api/analyze-routes/` | Full 3-route generation, ETA weather sampling, risk classification, ranking, and 49-frame `0–48h` heatmap |

### `POST /api/analyze-routes/` Request Body

```json
{
  "origin": "Denver, CO",
  "destination": "Chicago, IL",
  "departure_time": "2026-12-07T08:00",
  "load_weight_lb": 42000,
  "sample_interval_miles": 25
}
```
- You may optionally pass `origin_point` / `destination_point` (`{ "label", "lat", "lon" }`) from `/api/geocode/` to skip server-side text geocoding.
- `sample_interval_miles` accepts `10`, `25`, or `50`.
- Status codes: `200` (success), `400` (validation / geocoding / datetime error), `422` (no drivable truck route found), `503` (upstream weather provider error).

---

## Local Development

Run commands from the `fullstack/` root directory.

> **Windows PowerShell tip:** Use `.\.venv\Scripts\python.exe` and `npm.cmd` (as shown below) to avoid Windows PowerShell `ExecutionPolicy` blocks on `.ps1` scripts. On macOS/Linux, substitute `.venv/bin/python` and `npm`.

### Option 1: Single-Port Mode (`http://127.0.0.1:8000/`)

Build the React bundle once, then run Django — Django serves the React UI at `/` and the REST API at `/api/*`:

```powershell
cd frontend
npm.cmd install
npm.cmd run build

cd ..\backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe manage.py migrate
.\.venv\Scripts\python.exe manage.py runserver 8000
```

Open **`http://127.0.0.1:8000/`**.

### Option 2: Hot-Reload Dev Mode (`http://localhost:5173/`)

Terminal 1 — Backend (`http://127.0.0.1:8000`):
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe manage.py migrate
.\.venv\Scripts\python.exe manage.py runserver 8000
```

Terminal 2 — Frontend (`http://localhost:5173`):
```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```

Open **`http://localhost:5173/`** (Vite proxies `/api/*` directly to `http://127.0.0.1:8000`).

### Option 3: Docker Compose (`http://localhost:3000/`)

```bash
docker compose up --build
```

Open **`http://localhost:3000/`**.

### Pre-Warm Quick Corridor Caches (Optional)

```powershell
cd backend
.\.venv\Scripts\python.exe manage.py warm_presets
```

---

## Testing, Linting & CI Pipeline

### Backend (`45` pytest cases + Ruff + Django system check)
```powershell
ruff check backend
cd backend
.\.venv\Scripts\python.exe manage.py check
.\.venv\Scripts\python.exe -m pytest -v
```

### Frontend (`7` Vitest cases + TypeScript/Vite build + Playwright E2E)
```powershell
cd frontend
npm.cmd test
npm.cmd run build
npm.cmd run test:e2e
```

CI automatically runs all of these checks on pushes and pull requests via [.github/workflows/ci.yml](.github/workflows/ci.yml).

---

## Environment Variables

| Variable | Scope | Default / Behavior |
|---|---|---|
| `DJANGO_DEBUG` | Backend | `True` locally; set `False` in production |
| `DJANGO_SECRET_KEY` | Backend | Dev fallback locally; auto-generated or required in production |
| `DJANGO_ALLOWED_HOSTS` | Backend | `localhost,127.0.0.1,.onrender.com` |
| `CORS_ALLOWED_ORIGINS` | Backend | Allows all origins when unset; comma-separated origin list in production |
| `DATABASE_URL` | Backend | Optional PostgreSQL URL (defaults to SQLite `db.sqlite3`) |
| `REDIS_URL` | Backend | Optional Redis URL for multi-instance shared caching |
| `MAPBOX_ACCESS_TOKEN` | Backend | Optional high-SLA Mapbox Directions token (runs alongside Valhalla/OSRM) |
| `VALHALLA_BASE_URL` | Backend | `https://valhalla1.openstreetmap.de` |
| `OSRM_BASE_URL` | Backend | `https://router.project-osrm.org` |
| `PHOTON_BASE_URL` | Backend | `https://photon.komoot.io` |
| `NOMINATIM_BASE_URL` | Backend | `https://nominatim.openstreetmap.org` |
| `OPEN_METEO_BASE_URL` | Backend | `https://api.open-meteo.com` |
| `VITE_API_BASE_URL` | Frontend | Leave blank in local dev; set to deployed Django URL in production |

---

## Production Deployment

### Option A: 1-Click Render Blueprint (`render.yaml`, 100% Free)
1. Push the repository root (`fullstack/`) to GitHub.
2. In **Render Dashboard** -> **New +** -> **Blueprint**, connect your repository.
3. Render reads [render.yaml](render.yaml) and deploys:
   - **`spotter-routing-api`**: Free Python Web Service running Gunicorn (`--workers 1 --threads 6 --timeout 90` tuned for `512 MB RAM` containers) + WhiteNoise.
   - **`spotter-routing-web`**: Free Static Site with SPA rewrites and `VITE_API_BASE_URL` automatically wired via `envVarKey: RENDER_EXTERNAL_URL`.
4. *(Note: Render free web services spin down after 15 minutes of inactivity and take ~45s to wake on the first request.)*

### Option B: Vercel (Frontend) + Render (Backend)
1. Deploy `backend/` on Render as a Python Web Service:
   - **Build Command:** `pip install -r requirements.txt && python manage.py collectstatic --noinput`
   - **Start Command:** `python manage.py migrate --noinput && gunicorn config.wsgi:application --bind 0.0.0.0:$PORT --workers 1 --threads 6 --timeout 90`
   - **Env Vars:** `DJANGO_DEBUG=False`, `DJANGO_SECRET_KEY=<random-secret>`, `DJANGO_ALLOWED_HOSTS=.onrender.com`, `CORS_ALLOWED_ORIGINS=https://<your-vercel-app>.vercel.app`
2. Deploy `frontend/` on Vercel:
   - **Root Directory:** `frontend`
   - **Env Var:** `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`
