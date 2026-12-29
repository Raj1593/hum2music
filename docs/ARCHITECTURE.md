# HUM2MUSIC architecture (Phase 1)

## Purpose

HUM2MUSIC will convert humming and vocals into instrument performances, then mix them on a multitrack timeline. Phase 1 only establishes the application shell, data model, and service wiring. Pitch detection, MIDI, SoundFonts, and effects are **not** implemented yet.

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
- Dashboard, studio placeholder, instrument catalog, settings.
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
- Librosa / pYIN / Basic Pitch for pitch and note tracking (local, no paid keys).
- Pretty MIDI + FluidSynth for synthesis.
- Pedalboard for mix/master.
- Celery jobs for long conversions.
