# Phase 1 complete

## In scope

- Monorepo with `frontend/` and `backend/`
- Dark studio dashboard: Create New Project, Recent Projects, Open Music Studio, Instrument Library, Settings
- FastAPI with CORS, JSON logging, request IDs, error handlers
- PostgreSQL schema for projects, tracks, settings
- Redis health checks and Celery worker image
- Docker Compose for all services
- PWA manifest placeholder (no service worker)

## Out of scope (do not treat as bugs)

- Hum-to-MIDI / vocal-to-instrument models
- Waveform editor, mixer, mastering
- FluidSynth playback
- Cloud inference providers
- Authentication

## Next steps (Phase 2)

1. Capture microphone audio in the studio (Web Audio API).
2. Run local pitch tracking (pYIN / Basic Pitch) on the worker.
3. Write MIDI with Pretty MIDI and render via FluidSynth.
4. Display results in WaveSurfer / Tone.js tracks.
