# Phase 2 — Professional UI/UX

Phase 2 is the studio interface plus local Web Audio playback. It does not add pitch detection, SoundFont rendering, mixing processors, or mastering.

## Working features

- Dashboard lists and creates projects through the existing FastAPI API.
- Opening a project loads name, tempo, and track metadata from `/api/v1/projects/{id}`.
- Instrument library reads `/api/v1/instruments`, supports search/filter, oscillator preview, and assignment to the selected studio track.
- Audio settings load and save processing mode, tempo, and sample rate through `/api/v1/settings`.
- Microphone recording uses `getUserMedia` + `MediaRecorder`. Takes can be replayed in the browser.
- Audio upload decodes the file with the Web Audio API and draws a waveform when decoding succeeds.
- Studio transport plays MIDI sketches and recorded takes through the Web Audio API.
- Playhead follows the audio clock. Stop returns to the start. Loop reschedules playback.
- BPM changes the playback rate of the sequencer.
- Mute, solo, and volume control per-track GainNodes.
- Piano-roll notes can be created, selected, resized, deleted, and persisted in `localStorage`.
- Takes are stored in IndexedDB with structured metadata for later backend upload.
- Service health chips still call `/health` and `/ready`.

## Honest limits

- MIDI playback uses a browser oscillator / noise preview, not FluidSynth or SoundFonts.
- Session, MIDI, mixer, and takes persist in the browser, not PostgreSQL.
- There is no hum-to-instrument conversion.

## Out of scope

- Hum-to-MIDI / vocal-to-instrument models
- FluidSynth / SoundFont playback
- Pedalboard mix/master
- Phase 3 audio engine work

## Audit

See [Phase 2 completion audit](PHASE2_AUDIT.md) for the feature classification and test results.
