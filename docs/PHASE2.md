# Phase 2 — Professional UI/UX

Phase 2 is the studio interface. It does not add pitch detection, MIDI synthesis, mixing, or mastering.

## Working features

- Dashboard lists and creates projects through the existing FastAPI API.
- Opening a project loads name, tempo, and track metadata from `/api/v1/projects/{id}`.
- Instrument library reads `/api/v1/instruments` and supports search/filter in the browser.
- Audio settings load and save processing mode, tempo, and sample rate through `/api/v1/settings`.
- Microphone recording uses `getUserMedia` + `MediaRecorder`. Takes can be played back in the browser.
- Audio upload decodes the file with the Web Audio API and draws a waveform when decoding succeeds.
- Service health chips still call `/health` and `/ready`.

## UI-only features

- Transport play/pause/loop and the moving playhead (no mix engine).
- Track mute, solo, arm, and volume faders (local React state).
- Timeline clips (placeholder arrangement, not recorded audio).
- Piano roll note editing (in-memory MIDI sketch, no synth).
- Browser-only preferences: buffer size, metronome, count-in, preferred input label.
- Instrument detail pane (no preview sound).

## Out of scope

- Hum-to-instrument conversion
- FluidSynth / SoundFont playback
- Pedalboard mix/master
- Persisting audio takes or MIDI to the backend
- Phase 3 audio engine work
