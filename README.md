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

Recorded audio is stored in PostgreSQL (`project_takes`, up to 50 MB per take) and cached in the browser's IndexedDB. Recordings made before this are uploaded the next time the project is opened in the browser that holds them.

PostgreSQL, Redis and the API are published on `127.0.0.1` only. To open the app from another computer on your network, browse to `http://<host-ip>:3000`. API calls are then proxied through the frontend. The app has no authentication, so only expose it on a trusted network. Browsers allow microphone recording only on HTTPS or localhost.

Each frontend build gets a unique ID, served at `/build-id`. Open tabs check it and reload into a new build. Automatic reloads wait while there are unsaved studio or Settings changes, and a manual reload keeps and restores them.

## Data protection

- **Upload limits** are enforced while the request body arrives. Oversized uploads get HTTP 413. Configure `MAX_TAKE_BYTES` (50 MB), `MAX_SAVE_AS_BYTES` (200 MB), `MAX_SAVE_AS_FILES` (100) and `MAX_JSON_BODY_BYTES` (10 MB).
- **Storage quotas** for recorded audio are set with `PROJECT_STORAGE_QUOTA_BYTES` (500 MB) and `USER_STORAGE_QUOTA_BYTES` (5 GB). Exceeding one returns HTTP 507 with `code`, `scope`, `used_bytes`, `quota_bytes` and `requested_bytes`.
- **Ownership**: projects carry an `owner_id`. Until authentication exists, every request uses `DEFAULT_OWNER_ID` (`local`). To add authentication, resolve the user in `get_current_owner` in `backend/app/identity.py`.
- **Migrations** use Alembic (`backend/migrations`) and run when the backend starts, or manually with `alembic upgrade head`. Existing databases are adopted in place. Downgrades are refused because they would drop data.
- **Save As retries** reuse an idempotency key stored in the browser and recorded in PostgreSQL.
- **Upload validation**: uploads are identified by their content. Melody extraction reads the header and rejects overlong audio before decoding it. New recordings must be a recognised audio container (WAV, MP3, WebM, Ogg, FLAC, MP4/M4A, AAC, AIFF, CAF, AU, AMR); recordings already stored are not re-checked.
- **Session versions**: a project whose session version is unknown is refused by the studio and the API, and its data is left unchanged. New session and track fields are included in the change fingerprint automatically.
- **Backups**: see [Backup and migrations](docs/BACKUP_AND_MIGRATIONS.md).
- **Concurrent edits**: every PATCH needs `expected_updated_at` (428 if missing, 409 if stale). Tabs detect each other's edits, keep diverging edits in a separate local draft, and offer to save them as a new project or discard them.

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
pip install -r requirements-dev.txt
pytest
```

Each run creates a disposable `hum2music_test_<id>` database on the configured PostgreSQL server, empties it after every test and drops it at the end. Tests never connect to the development database. The role needs `CREATEDB`; set `TEST_DATABASE_ADMIN_URL` to use another server. Database tests are skipped when no server is reachable, unless `REQUIRE_TEST_DB=1`.

GitHub Actions runs these checks in `.github/workflows/ci.yml`. After changing `backend/requirements*.txt`, regenerate `backend/requirements-ci.lock` with `pip freeze` from a clean Python 3.12 Linux install of `requirements-dev.txt`.

```bash
cd frontend
npm test
npm run test:audio
npm run lint
npm run typecheck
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
| POST | `/api/v1/projects/save-as` | Create a project with its session and audio in one transaction |
| GET | `/api/v1/projects/save-as/{request_id}` | Project created by an earlier Save As request |
| GET | `/api/v1/projects/{id}/storage` | Storage usage and quotas |
| GET | `/api/v1/projects/{id}/takes` | List stored recordings |
| PUT | `/api/v1/projects/{id}/takes/{take_id}` | Upload recording audio and metadata |
| GET | `/api/v1/projects/{id}/takes/{take_id}/audio` | Download recording audio |
| DELETE | `/api/v1/projects/{id}/takes/{take_id}` | Delete a recording and its session reference |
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
- [P1.4.1 quiet-note detection](docs/P1.4.1.md)
- [P1.5 expressive pitch detection](docs/P1.5.md)
- [P1.5 expressive benchmark](benchmark/P15.md)
- [Phase 4.1 sampled piano engine](docs/PHASE4_1.md)
- [Backup and migrations](docs/BACKUP_AND_MIGRATIONS.md)
- [Benchmark framework](benchmark/README.md)
- [Transcription baseline](benchmark/BASELINE.md)
