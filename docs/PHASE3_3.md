# Phase 3.3 — Melody accuracy and tuning intelligence

Phase 3.3 improves the existing local humming-to-MIDI pipeline. Extraction still writes MIDI to Lead and keeps the original recording on Vocal / Hum. Piano playback, take deletion, piano-roll editing, mute/solo, and session persistence remain in place.

## Pitch detection

- Tracker remains Librosa pYIN. YIN was compared on the same frames and was not adopted: it has no voicing model, so silence and noise handling would regress.
- Analysis audio is DC-filtered and high-passed at 65 Hz before tracking.
- pYIN `fmax` is C7 so high humming is not forced down an octave. `fmin` stays C2.
- Octave jumps of about 12 or 24 semitones are corrected against the local median.
- Voicing accepts stable pYIN pitch even when voiced probability is pessimistic in noise.
- Confidence combines voicing probability, local pitch stability in cents, and frame energy versus the noise floor. It is not an accuracy percentage.

## Note segmentation

- A longer median contour is used for note identity so vibrato does not create extra notes.
- Pitch changes use hysteresis and a short confirmation window.
- Brief unstable excursions that return to the same pitch are absorbed.
- Repeated notes split on silence or on a clear energy re-articulation.

## Melody Tuning Assistant

Correction is optional. Defaults keep the original extracted notes.

- Reference tuning, A4 = 440 Hz by default, adjustable from 400–480 Hz
- Key estimation with the Krumhansl-Schmuckler profiles, reported only when confidence is high enough
- Optional pitch correction and optional scale-aware correction
- Adjustable correction strength
- Optional timing quantization
- Preserve-expression option
- Original versus corrected comparison
- Manual piano-roll editing remains available

`POST /api/v1/audio/tune-melody` applies these options to already extracted notes. Scale correction is never applied unless requested.

## Limits

- Detection is still monophonic.
- The studio arrangement is still 4 bars.
- Piano samples cover MIDI 36–84; higher notes are played by pitch-shifting the nearest sample.
- Real room recordings can still confuse segmentation when pitch slides slowly between notes.
