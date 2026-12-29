# HUM2MUSIC Phase 2 Completion Audit Report

This report covers the Phase 2 studio UI and the follow-up work that replaced placeholder transport behavior with local Web Audio playback. No AI conversion pipeline was added.

## 1. Features fully implemented

- Dashboard project list and create, using the FastAPI project API.
- Opening a project loads name, tempo, and track metadata from `/api/v1/projects/{id}`.
- Instrument catalogue load, search, and family filter from `/api/v1/instruments`.
- Audio settings load/save for processing mode, default tempo, and sample rate.
- Studio Play / Pause / Stop with a Web Audio clock.
- Playhead movement synced to that clock, plus bar seek on the timeline.
- BPM and Loop affecting sequencer playback.
- Track mute, solo, and volume routed through per-track GainNodes.
- Instrument assignment from the track dropdown and from the library.
- Audio upload, Web Audio decode, waveform display, and browser replay.
- Take placement onto the armed studio track, with metadata in `localStorage` and audio blobs in IndexedDB.
- Health chips for API, PostgreSQL, and Redis.

## 2. Features partially implemented

- **Piano roll.** Notes can be created, selected, resized, deleted, played, and saved in the browser. They are not stored in PostgreSQL.
- **MIDI playback.** Transport plays notes, but with a browser oscillator/noise preview, not FluidSynth or SoundFonts.
- **Microphone recording.** `getUserMedia` + `MediaRecorder`, input meter, and replay are implemented. The audit run verified upload/replay and studio take persistence, not a live microphone capture.
- **Session persistence.** Tempo, tracks, mixer state, MIDI, and takes persist in the browser. They are structured for later backend upload, but the backend has no MIDI/audio endpoints yet.
- **Library preview.** Preview plays a short Web Audio tone. It is not a SoundFont audition.

## 3. Features that are UI-only

- Settings preferences for buffer size, metronome, and count-in. These stay in browser `localStorage` and do not drive an audio engine.
- Track **Arm** is used to choose the destination track for a new take. It does not arm a hardware input path beyond that.

## 4. Features not implemented

- Hum-to-MIDI or vocal-to-instrument conversion.
- Librosa, Basic Pitch, or pYIN analysis.
- Pretty MIDI export.
- FluidSynth / SoundFont rendering.
- Pedalboard mix or mastering.
- Backend persistence of MIDI, takes, mute/solo/volume, or instrument assignment.
- Phase 3 audio-engine work.

## 5. Microphone recording and playback test results

**Implemented path:** `/record` and the studio Record dock use `getUserMedia`, `MediaRecorder`, an analyser level meter, upload, waveform decode, and `<audio>` replay.

**Tests actually run:**

- Uploaded `tone.wav` on `/record`.
- Confirmed the take appeared and an `<audio>` control was present (`replay: true`).
- Uploaded the same file in the studio Record dock.
- Confirmed the untitled session stored 1 take (`takeCount: 1`).

**Not run:** a live microphone recording. The automated browser session did not grant or exercise mic capture.

## 6. Piano roll note creation, editing and saving test results

**Creation:** Clicking `C#4` step 2 increased note cells from 32 to 34, which matches a new 2-step note.

**Saving:** After reload, `localStorage` key `hum2music.session.untitled` still contained track `t1` with 8 notes: the 7 seed notes plus the created note.

**Editing controls present:** Shorter, Longer, and Delete, plus keyboard resize/delete. Those edit actions were implemented and lint/typechecked, but the audit browser run did not separately click Shorter, Longer, or Delete.

## 7. Studio Play/Stop and audio playback test results

**Play:** After Play, the transport switched to Pause and the clock moved from `00:00.00` to `00:00.80`.

**Stop:** Stop returned the clock to `00:00.00` and restored the Play button.

**Playback engine:** Play schedules Web Audio sources for MIDI notes and decoded takes. Mute/solo were toggled in the browser (`aria-pressed: true`).

**Limit of the test:** The run confirmed transport state and playhead timing. It did not capture speaker output, so audible playback was not independently recorded.

## 8. Instrument selection and filtering test results

**Filter:** Searching `sax` reduced the library to 1 result, Tenor Sax.

**Assignment, first attempt:** Failed. After filtering, Assign still wrote `grand-piano` because selection ignored the filtered list.

**Assignment, after the selection fix:** Assign wrote `tenor-sax` onto the first untitled-session track. The studio track dropdown showed Tenor Sax.

**Track dropdowns:** Each track has an instrument `<select>` populated from the API catalogue.

## 9. Files created and modified

**Created**

- `frontend/src/lib/engine.ts`
- `frontend/src/lib/session-store.ts`

**Modified in the audit pass**

- `frontend/src/lib/audio.ts`
- `frontend/src/lib/studio.ts`
- `frontend/src/components/studio/StudioWorkspace.tsx`
- `frontend/src/components/studio/TransportBar.tsx`
- `frontend/src/components/studio/TrackList.tsx`
- `frontend/src/components/studio/Timeline.tsx`
- `frontend/src/components/studio/PianoRoll.tsx`
- `frontend/src/components/studio/RecordDeck.tsx`
- `frontend/src/app/library/page.tsx`
- `docs/PHASE2.md`

**Already present from earlier Phase 2 UI work**

- Dashboard, studio, record, library, settings pages
- `AppShell`, `CreateProjectModal`, UI primitives
- `docs/PHASE2.md` originally described the earlier UI-only transport

**Unrelated dirty files, not part of this audit**

- `backend/requirements.txt`
- `docs/ARCHITECTURE.md`

The last commit on `main` at audit time was `90cd8a2` (Phase 2 UI). The audit playback changes were local at the time of the report.

## 10. Lint, TypeScript and production build results

| Check | Result |
| --- | --- |
| `npm run lint` | Passed. No ESLint warnings or errors. |
| `npx tsc --noEmit` | Passed. |
| `npm run build` | Passed. Routes built: `/`, `/library`, `/record`, `/settings`, `/studio`. |

The production build was run twice: once after the playback work, and again after the library assignment fix. Both succeeded.

## 11. Remaining errors and recommendations

**Remaining issues**

- Live microphone capture was not verified in the audit browser run.
- Audible output was not captured; only transport timing and UI state were checked.
- Piano-roll Shorter / Longer / Delete were not separately exercised in the browser.
- MIDI playback is a preview synth, not the planned SoundFont engine.
- Session, MIDI, and takes are browser-only.
- `next start` warns that `output: standalone` is intended for `node .next/standalone/server.js`. The app still served on port 3000.
- Track rows are taller than timeline lanes, so the arrangement grid is visually uneven.
- A muted+solo track can make a MIDI clip look nearly invisible.

**Recommendations before Phase 3**

1. Manually record from a real microphone, then confirm replay and timeline playback.
2. Listen to Play and confirm mute/solo/volume change the audible mix.
3. Exercise piano-roll resize and delete, then reload to confirm persistence.
4. Add backend endpoints later for MIDI and takes; keep the current session/take schema.
5. Replace the oscillator preview with FluidSynth only when Phase 3 starts.
6. Commit the audit playback changes separately from the unrelated `requirements.txt` and `ARCHITECTURE.md` edits.

Phase 3 was not started.
