# HUM2MUSIC

Professional AI-powered music production app.

**Phase 1** established the FastAPI backend, PostgreSQL, Redis, Celery, and Docker.
**Phase 2** adds the professional studio UI.
**Phase 3** adds local humming-to-MIDI extraction with Librosa pYIN. Phase 3.1/3.2 add sample-based piano playback, take deletion, and piano-roll editing. Phase 3.3 improves pitch accuracy, note segmentation, and optional melody tuning. Mixdown is not implemented yet.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS |
| Backend | Python, FastAPI |
| Database | PostgreSQL 16 |
| Jobs | Redis 7, Celery |
| Deploy | Docker Compose |

No paid API keys are required.

## Quick start (Docker)

```bash
copy .env.example .env
docker compose up --build
```

- App: http://localhost:3000
- API: http://localhost:8000
- OpenAPI: http://localhost:8000/docs

## Local development

Start Postgres and Redis:

```bash
docker compose up postgres redis
```

Backend:

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Frontend:

```bash
cd frontend
npm install
npm run dev
```

Worker (optional):

```bash
cd backend
celery -A app.celery_app.celery_app worker --loglevel=INFO
```

## Tests

```bash
cd backend
set SKIP_DB_INIT=true
pytest
```

```bash
cd frontend
npm run lint
npx tsc --noEmit
npm run build
```

## API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Process liveness |
| GET | `/ready` | Database and Redis probes |
| GET/POST | `/api/v1/projects` | Project list/create |
| GET | `/api/v1/projects/{id}` | Project detail, including saved studio session |
| PATCH | `/api/v1/projects/{id}` | Save project name, tempo, tracks, and studio session |
| GET | `/api/v1/instruments` | Static SoundFont catalog metadata |
| GET/PATCH | `/api/v1/settings` | Hybrid processing preferences |
| POST | `/api/v1/audio/extract-midi` | Upload WAV audio and extract MIDI notes with pYIN |
| POST | `/api/v1/audio/tune-melody` | Optionally correct extracted notes; original notes are preserved |

## UI routes

| Route | Purpose |
| --- | --- |
| `/` | Studio dashboard |
| `/studio` | Multitrack workspace, timeline, piano roll |
| `/record` | Microphone capture and audio upload |
| `/library` | Instrument catalog |
| `/settings` | Audio and session settings |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Phase 1 notes](docs/PHASE1.md)
- [Phase 2 notes](docs/PHASE2.md)
- [Phase 2 completion audit](docs/PHASE2_AUDIT.md)
- [Phase 3 notes](docs/PHASE3.md)
- [Phase 3.3 melody accuracy](docs/PHASE3_3.md)
