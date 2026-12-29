# HUM2MUSIC architecture (Phase 1)

## Purpose

HUM2MUSIC will convert humming and vocals into instrument performances, then mix them on a multitrack timeline. Phase 1 only establishes the application shell, data model, and service wiring. Pitch detection, MIDI, SoundFonts, and effects are **not** implemented yet.

## Docker prerequisites and dependencies

### Host requirements

- Windows 10/11 with Docker Desktop and Linux containers enabled.
- Docker Engine and Docker Compose v2 (`docker compose`).
- Internet access during the first pull/build.
- Free host ports:
  - `3000` — frontend
  - `8000` — backend
  - `5432` — PostgreSQL
  - `6379` — Redis
- A repository-root `.env` file. The current project `.env` is usable.

Do not copy `.env.example` as-is because it currently contains Git merge-conflict markers. The Compose backend and worker override the database/Redis URLs from `.env` with Docker network URLs, while the frontend receives `NEXT_PUBLIC_API_URL=http://localhost:8000`.

### Docker images

Compose pulls or builds:

- `postgres:16-alpine`
- `redis:7-alpine`
- `python:3.12-slim`
- `node:22-alpine`
- Local `hum2music-backend`, `hum2music-worker`, and `hum2music-frontend` images

The backend image installs `libpq5` for PostgreSQL support. The frontend build runs `npm ci` from `package-lock.json`.

### Backend Python dependencies

The backend and worker Dockerfiles install [backend/requirements.txt](../backend/requirements.txt):

- `fastapi==0.115.8`
- `uvicorn[standard]==0.34.0`
- `sqlalchemy==2.0.45`
- `psycopg[binary]==3.2.10`
- `pydantic==2.12.5`
- `pydantic-settings==2.12.0`
- `celery==5.4.0`
- `redis==6.1.0`
- `httpx==0.28.1`
- `pytest==8.3.5`
- `python-json-logger==3.2.1`
- `python-multipart==0.0.20`
- `alembic==1.14.1`

The `redis==6.1.0` pin is required by the current Celery/Kombu Redis transport. Older `redis-py` versions cause a `VersionMismatch` worker error.

### Frontend npm dependencies

Runtime dependencies from [frontend/package.json](../frontend/package.json):

- `react ^19.0.0`
- `react-dom ^19.0.0`
- `next 15.1.6`

Development/build dependencies:

- `typescript ^5`
- `@types/node ^20`
- `@types/react ^19`
- `@types/react-dom ^19`
- `postcss ^8`
- `tailwindcss ^3.4.1`
- `eslint ^9`
- `eslint-config-next 15.1.6`
- `@eslint/eslintrc ^3`

Node/npm do not need to be installed on the Windows host when running through Docker.

### Compose services

- `postgres` — PostgreSQL database with persistent `postgres_data` volume.
- `redis` — Redis cache, Celery broker, and result backend.
- `backend` — FastAPI/Uvicorn API on host port `8000`.
- `worker` — Celery worker for `hum2music.ping`.
- `frontend` — production Next.js server on host port `3000`.

Compose waits for PostgreSQL and Redis health checks before starting backend and worker.

## Next step: run Docker Compose

Open PowerShell in the repository root:

```text
C:\Users\Raju\hum2music
```

Start or recreate all services and rebuild local images:

```powershell
docker compose up -d --build
```

Check service state:

```powershell
docker compose ps
```

Check worker startup:

```powershell
docker compose logs --tail=50 worker
```

The worker should reach:

```text
celery@... ready.
```

Verify the frontend and backend:

```powershell
curl.exe -sS -o NUL -w "frontend_http=%{http_code}`n" http://localhost:3000/
curl.exe -sS http://localhost:8000/
```

The frontend should return `frontend_http=200`.

If a required host port is occupied, identify the owning process:

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
    Select-Object LocalAddress,LocalPort,@{n='PID';e={$_.OwningProcess}}
```

Replace `3000` with `8000`, `5432`, or `6379` as needed. Stop only the process you intentionally own, or change the Compose host-port mapping.

## System diagram

```
Browser (Next.js)
  └── REST JSON ──▶ FastAPI
                      ├── PostgreSQL (projects, tracks, settings)
                      ├── Redis (health + future job broker)
                      └── Celery worker (ping task only)
```

## Frontend

- Next.js 15 App Router, React 19, TypeScript, Tailwind CSS.
- Talks to the API through `NEXT_PUBLIC_API_URL` (`src/lib/api.ts`).
- Phase 2 UI: dashboard, multitrack studio, piano roll, record/upload, instrument library, audio settings.
- Studio editing state (clips, MIDI notes, mute/solo) is local to the browser.
- Microphone capture uses the Web Audio / MediaRecorder APIs. Takes are not uploaded to FastAPI yet.
- `public/manifest.json` reserves PWA install metadata. No service worker yet.

## Backend

- FastAPI app in `backend/app/main.py`.
- SQLAlchemy 2 + psycopg for PostgreSQL.
- Tables created on startup (`init_db`).
- JSON logs, request IDs (`x-request-id`), HTTP/validation/unhandled error handlers.
- Celery app is configured; the only task is `hum2music.ping`.

## Data

| Table | Role |
| --- | --- |
| `projects` | Studio sessions |
| `tracks` | Empty track rows created with a project |
| `app_settings` | Processing mode, default tempo, sample rate |

Instrument rows are **not** in the database. They come from `backend/app/instruments.py` as a catalog for future SoundFont mapping.

## Processing modes

Settings accept `local`, `cloud`, or `hybrid`. Phase 1 stores the preference only. No remote inference is called.

## Planned (later phases)

- Web Audio API, Tone.js, WaveSurfer.js in the studio.
- Librosa pYIN humming-to-MIDI extraction is implemented in Phase 3 (`POST /api/v1/audio/extract-midi`).
- Pretty MIDI + FluidSynth for synthesis.
- Pedalboard for mix/master.
- Celery jobs for long conversions.
