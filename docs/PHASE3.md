# Phase 3 — Audio processing foundation

Phase 3 adds the first working humming-to-MIDI pipeline. A take is recorded or uploaded, previewed, analyzed locally with Librosa pYIN, and written as MIDI notes on the Lead track. The original audio stays on Vocal / Hum.

## Working features

- `POST /api/v1/audio/extract-midi` accepts a WAV upload and returns detected notes.
- Pitch tracking uses Librosa 1.0.1 `pyin`, which is compatible with the Docker Python 3.12 image.
- Analysis converts audio to mono, resamples to 22.05 kHz, peak-normalizes, and rejects silence, oversize files, and undecodable uploads.
- pYIN estimates pitch, voicing, and confidence over time. Consecutive voiced frames are grouped into notes with start, duration, velocity, and confidence.
- The studio and record pages expose **Extract Melody**.
- Browser takes (including microphone WebM) are decoded and re-encoded as WAV before upload.
- Extracted notes are written to Lead only. Vocal / Hum remains audio-only.
- Existing Lead notes are replaced only after confirmation.
- Playback uses the existing Web Audio MIDI preview engine.
- Phase 3.1/3.2 enhancements: sample-based Grand Piano playback, master volume, take deletion, and piano-roll editing. See `docs/PHASE3_ENHANCEMENTS.md`.
- Phase 3.3 improves pitch tracking, segmentation, analysis, and optional tuning. See `docs/PHASE3_3.md`.

## Honest limits

- Detection is monophonic. Chords and overlapping voices are not supported.
- Accuracy depends on a clear hum, limited background noise, and stable pitch.
- The studio arrangement is still 4 bars, so notes that start after that window are omitted.
- Grand Piano playback uses bundled FluidR3 samples. Other MIDI instruments still use oscillator or noise preview.
- Session MIDI and takes remain in the browser, not PostgreSQL.

## Out of scope

- Neural timbre transfer or cloud inference
- Full multi-instrument SoundFont rendering
- Mix / master processors
