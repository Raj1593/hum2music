<<<<<<< HEAD
# HUM2MUSIC

Professional AI-powered music production app. **Phase 1** is the foundation: dashboard, FastAPI, PostgreSQL, Redis, Celery wiring, and Docker. Humming conversion, mixing, and synthesis are not implemented yet.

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

Worker (optional in Phase 1):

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
npm run build
```

## Phase 1 API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Process liveness |
| GET | `/ready` | Database and Redis probes |
| GET/POST | `/api/v1/projects` | Project CRUD (create + list + get) |
| GET | `/api/v1/instruments` | Static SoundFont catalog metadata |
| GET/PATCH | `/api/v1/settings` | Hybrid processing preferences |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Phase 1 notes](docs/PHASE1.md)
=======
# HUM2MUSIC

Professional AI-powered music production app. **Phase 1** is the foundation: dashboard, FastAPI, PostgreSQL, Redis, Celery wiring, and Docker. Humming conversion, mixing, and synthesis are not implemented yet.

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

Worker (optional in Phase 1):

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
npm run build
```

## Phase 1 API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Process liveness |
| GET | `/ready` | Database and Redis probes |
| GET/POST | `/api/v1/projects` | Project CRUD (create + list + get) |
| GET | `/api/v1/instruments` | Static SoundFont catalog metadata |
| GET/PATCH | `/api/v1/settings` | Hybrid processing preferences |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Phase 1 notes](docs/PHASE1.md)
>>>>>>> 8578452a44fa17dd53840e59eecd459e4c1a3a6d
