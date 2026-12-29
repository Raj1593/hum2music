# Phase 3.1 / 3.2 — Piano playback and editing

These enhancements sit on top of the Phase 3 humming-to-MIDI pipeline. Extraction, Vocal / Hum isolation, and Lead MIDI destination are unchanged.

## Phase 3.1 — Piano sound

- Grand Piano MIDI playback uses bundled FluidR3 acoustic grand samples for MIDI notes 36–84.
- Samples are cached in memory after the first load. Quiet source samples are peak-normalized so the default piano is audible without clipping.
- The transport bar shows loading progress, ready, or fallback status.
- If samples cannot be loaded, playback falls back to the previous oscillator synth.
- MIDI velocity scales note intensity. Piano notes use a short attack and a release tail so overlapping notes can ring together.
- Master volume is independent of per-track volume. Mute and solo still apply at the track gain stage.
- A compressor on the master bus reduces clipping when several notes overlap.
- Instrument metadata, sample loading, and rendering live in `frontend/src/lib/instruments/` so later sampled, physical-model, or neural engines can plug in without rewriting the mixer.

## Phase 3.2 — Recording management and MIDI editing

- Each take has a Delete action with confirmation. Deletion removes the IndexedDB blob and the session metadata.
- Piano-roll notes can be moved, resized, multi-selected, duplicated, and deleted.
- Snap can be set to bar, half-bar, quarter, eighth, sixteenth, or off.
- Undo and redo cover move, pitch, duration, delete, duplicate, and velocity. A drag is one undo step.
- Keyboard shortcuts work when the piano roll is focused: Delete/Backspace, Ctrl+Z, Ctrl+Y, Ctrl+A, Escape.

## Persistence

MIDI edits and master volume are saved in the existing local session. Takes remain in IndexedDB. Deleted takes stay deleted after refresh.
