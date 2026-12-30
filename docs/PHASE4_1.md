# Phase 4.1 — Sampled piano engine

## Architecture

`StudioEngine` (`frontend/src/lib/engine.ts`) still owns the transport, mixer and master output. Piano tracks now render through modules in `frontend/src/lib/instruments/`:

- `sample-bank.ts` reads a sample manifest, picks a velocity layer and key zone, and loads only the samples a session needs. Loads are deduplicated, retried once and time-limited. Decoded audio is kept in a least-recently-used cache of about 160 MB, and compressed files are kept in the browser Cache API.
- `performance.ts` turns written notes into timed notes, applying articulation and sustain pedal, and decides which voices give way.
- `sampler.ts` plays up to 64 voices per track. Each voice has a short attack and an exponential release. Striking a key again damps its previous voice. Stopping fades voices over 30 ms.
- `types.ts` defines the `InstrumentRenderer` contract and `InstrumentCapabilities`.

Signal path: voice → instrument bus (expression, 25 Hz high-pass) → track gain → master gain → compressor → output.

Piano settings live in `frontend/src/lib/piano-sampler.ts`.

## Samples

Salamander Grand Piano V3 by Alexander Holm, CC BY 3.0. Four velocity layers, sampled every minor third across all 88 keys, about 11 MB. See `frontend/public/samples/salamander-v1/LICENSE.txt`. Rebuild with `python scripts/build_piano_samples.py`. Use a new folder name when changing samples, because browsers cache them.

## Performance data

Sessions accept optional fields. There are no editing controls for them yet.

- `note.articulation`: `normal`, `legato`, `staccato` or `accent`.
- `track.performance`: `articulation`, `expression` (0–1), `sustain` (boolean) and `pedal` (`[{ startStep, endStep }]`).

`vibratoDepth`, `vibratoRate` and `pitchBendSemitones` are supported by the sampler but disabled for piano.

## Tests

```bash
cd frontend
npm test
npm run test:audio   # needs the app running; set APP_URL to change the address
cd ../backend
pytest tests/test_piano_samples.py
```
