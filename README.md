# SpotterRoute — Weather-Aware Truck Routing

A full-stack **React + TypeScript + MapLibre GL JS** and **Django + Django REST Framework** dispatch platform that evaluates **3 distinct truck route options**, samples hourly weather forecasts at **10 / 25 / 50 mile** intervals aligned to **checkpoint ETAs**, applies **weather & cargo load-weight safety rules**, recommends the safest balanced route, and renders a **60fps 0–48 hour corridor weather heatmap**.

---

## Architecture & Free API Stack

All external services are 100% free and require **no paid API keys**:

| Layer | Provider / Tech | Role |
| --- | --- | --- |
| **Frontend & Map** | React 19 + TypeScript + Tailwind CSS v4 + **MapLibre GL JS** | 60fps WebGL corridor heatmap, route comparison, interactive checkpoint popups |
| **Base Map Tiles** | **OpenFreeMap** (`dark` & `positron` styles) | Keyless vector map tiles |
| **Backend API** | **Django + DRF + Gunicorn + WhiteNoise** | Orchestration, caching, deterministic risk & ranking engine |
| **Truck Routing** | **Valhalla** (`costing: "truck"`, `alternatives: 2`) + **OSRM** / perpendicular detour fallback | Generates up to 3 distinct corridors with maneuver-level speed profiles |
| **Geocoding** | **Photon (Komoot)** + **Nominatim (OSM)** fallback | Typo-tolerant place autocomplete & coordinate resolution |
| **Weather Forecast** | **Open-Meteo** batch `/v1/forecast` (`mph`, `in/hr`, UTC) | Hourly wind speed/gusts, stratiform + convective rain, snowfall, temperature & origin timezone |

---

## Risk, Load Weight & Recommendation Rules

### Checkpoint Thresholds

| Hazard | Low | Moderate | High | Severe | No Travel |
| --- | --- | --- | --- | --- | --- |
| **Wind** | `< 25 mph` | `25–34 mph` | `35–44 mph` | `45–54 mph` | `>= 55 mph` |
| **Rain** | `< 0.10 in/hr` | `0.10–0.25 in/hr` | `0.25–0.50 in/hr` | `0.50–1.00 in/hr` | `> 1.00 in/hr` |
| **Snow** | `< 0.5 in/hr` | `0.5–1.0 in/hr` | `1.0–2.0 in/hr` | `2.0–3.0 in/hr` | `> 3.0 in/hr` |

### Cargo Load-Weight Rules

- `>= 55 mph` wind -> **No Travel** for any load
- `45–54 mph` wind + `> 30,000 lb` load -> **No Travel**
- `35–44 mph` wind + `> 40,000 lb` load -> **Severe**

### Route Ranking Precedence

Routes are ranked deterministically using midpoint-Voronoi segment mile totals (guaranteeing `sum(tier_miles) == total_miles`):

1. Fewest **No Travel** miles *(safety gate)*
2. Fewest **Severe** miles
3. Fewest **High** miles
4. Lowest distance-weighted **average risk** (`1.0–5.0`)
5. Shortest **travel time**

---

## Project Structure

```text
fullstack/
├── backend/
│   ├── config/                   # Django settings, URLs, WSGI/ASGI
│   ├── routing_app/
│   │   ├── services/
│   │   │   ├── geocoding.py      # Photon + Nominatim fallback + cache
│   │   │   ├── http_client.py    # Thread-safe pooled HTTP sessions (keep-alive + gzip)
│   │   │   ├── routing.py        # Parallel Valhalla truck + OSRM routing & 3-route detours
│   │   │   ├── weather.py        # Open-Meteo batch client + 0-48h corridor heatmap grid
│   │   │   ├── risk_engine.py    # Pure threshold & load-weight rules
│   │   │   ├── recommender.py    # Segment-mile aggregation & ranking
│   │   │   └── trip_analyzer.py  # Parallel trip pipeline & RDP geometry simplification
│   │   ├── models.py
│   │   ├── serializers.py
│   │   ├── urls.py
│   │   ├── views.py              # API views + SPA fallback serving
│   │   └── tests/                # 44 deterministic unit & integration tests
│   ├── .env.example
│   ├── Dockerfile
│   ├── manage.py
│   ├── Procfile
│   ├── pytest.ini
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── api/client.ts
│   │   ├── components/           # MapView, ForecastSlider, TripForm, RouteCards, CheckpointPanel
│   │   ├── types/routing.ts
│   │   ├── utils/
│   │   │   ├── format.ts
│   │   │   └── routeSegments.ts  # Risk-colored polyline slicer
│   │   ├── test/                 # Vitest unit & component tests
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── .env.example
│   ├── Dockerfile
│   ├── index.html
│   ├── nginx.conf
│   ├── package.json
│   ├── vercel.json
│   └── vite.config.ts
├── docker-compose.yml
└── render.yaml
```

---

## API Reference

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health/` | Liveness check |
| `GET` | `/api/presets/` | Curated North American freight corridors |
| `GET` | `/api/geocode/?q=Denver` | Place autocomplete & coordinate lookup |
| `POST` | `/api/analyze-routes/` | Evaluate 3 routes, checkpoint risks, recommendation, and 49-frame `0–48h` heatmap |

Example `POST /api/analyze-routes/` payload:

```json
{
  "origin": "Denver, CO",
  "destination": "Chicago, IL",
  "departure_time": "2026-12-06T08:00",
  "load_weight_lb": 42000,
  "sample_interval_miles": 25
}
```

---

## Local Development

Run all commands from the `fullstack/` project root.

> **Windows PowerShell note:** Use `.\.venv\Scripts\python.exe` and `npm.cmd` (as shown below) to avoid PowerShell `ExecutionPolicy` blocks on `.ps1` scripts. On macOS/Linux, substitute `.venv/bin/python` and `npm`.

### Option 1: Single-Port Mode (`http://127.0.0.1:8000/`)

Build the React bundle once, then start Django — Django serves the UI at `/` and the API at `/api/*`:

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

Open **`http://127.0.0.1:8000/`** in your browser.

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

Open **`http://localhost:5173/`** in your browser (Vite proxies `/api/*` to `http://127.0.0.1:8000`).

### Option 3: Docker Compose (`http://localhost:3000/`)

```bash
docker compose up --build
```

Open **`http://localhost:3000/`** in your browser.

### Run Automated Tests

```powershell
# Backend (44 tests)
cd backend
.\.venv\Scripts\python.exe -m pytest -v

# Frontend (6 unit/component tests + Playwright E2E)
cd ..\frontend
npm.cmd test
npm.cmd run test:e2e
```

### Pre-Warm Quick Corridor Caches (Optional)

```powershell
cd backend
.\.venv\Scripts\python.exe manage.py warm_presets
```

---

## Environment Variables

| Variable | Scope | Description |
| --- | --- | --- |
| `DJANGO_DEBUG` | Backend | `True` locally, `False` in production |
| `DJANGO_SECRET_KEY` | Backend | Secret key (required in production) |
| `DJANGO_ALLOWED_HOSTS` | Backend | Comma-separated hostnames (e.g. `.onrender.com,localhost,127.0.0.1`) |
| `CORS_ALLOWED_ORIGINS` | Backend | Optional comma-separated frontend origins (allows all if omitted) |
| `DATABASE_URL` | Backend | Optional PostgreSQL URL (defaults to SQLite) |
| `REDIS_URL` | Backend | Optional Redis cache URL (defaults to `LocMemCache`) |
| `VITE_API_BASE_URL` | Frontend | Deployed Django API origin (leave empty in local dev) |

---

## Free Production Deployment

### Option A: 1-Click Render Blueprint (`render.yaml`, 100% Free)

1. Push the contents of `fullstack/` to a GitHub repository root.
2. In **Render Dashboard** -> **New +** -> **Blueprint**, connect your repository.
3. Render reads `render.yaml` and provisions:
   - `spotter-routing-api` (Free Python Web Service running Gunicorn + WhiteNoise)
   - `spotter-routing-web` (Free Static Site with `VITE_API_BASE_URL` wired to the API host)
4. *(Note: Render free web services spin down after 15 minutes of inactivity and take ~45s to wake on the first request.)*

### Option B: Vercel (Frontend) + Render (Backend)

1. Deploy `backend/` on Render as a Python Web Service:
   - **Build Command:** `pip install -r requirements.txt && python manage.py collectstatic --noinput`
   - **Start Command:** `python manage.py migrate --noinput && gunicorn config.wsgi:application --bind 0.0.0.0:$PORT --workers 2 --threads 4 --timeout 60`
   - **Env Vars:** `DJANGO_DEBUG=False`, `DJANGO_SECRET_KEY=<random-secret>`, `DJANGO_ALLOWED_HOSTS=.onrender.com`, `CORS_ALLOWED_ORIGINS=https://<your-vercel-app>.vercel.app`
2. Deploy `frontend/` on Vercel:
   - **Root Directory:** `frontend`
   - **Env Var:** `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`
