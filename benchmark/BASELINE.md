# pYIN transcription baseline

Evaluated on 30 December 2026. Per-clip results are in [baseline-results.json](baseline-results.json).

## Real human humming

**Pending.** No labelled real recordings have been supplied (0 recordings, 0 s). No real-world accuracy is claimed.

## Synthetic audio

These scores come from generated tones. They are useful for regression checks and for locating weaknesses, and they do not predict accuracy on human voices.

### Dataset

- 24 generated clips, four in each of six categories, with 112 reference notes.
- 97.2 s in total; clips last 3.5–6.8 s.
- Mono 16-bit WAV at 22050, 44100 and 48000 Hz.

### Test conditions

- Unmodified `extract_midi_from_file` (`librosa.pyin`), analysis at 22050 Hz, A4 = 440 Hz, accepted length 0.12–60 s.
- Scored on the integer MIDI notes returned before tuning or quantization.
- mir_eval 0.8.2. A note matches within 50 ms and 50 cents. Frame metrics use 10 ms frames. Scores are means over clips.
- Python 3.13.3, librosa 1.0.1, NumPy 2.5.5, SciPy 1.18.1, Numba 0.68.1, soundfile 0.13.1.
- Tones have five harmonics, 30 ms fades, 100–200 ms gaps and light white noise. Seed 20261230, generator version 1.

| Category | Stimulus |
| --- | --- |
| standard | Six 0.4 s notes, peak level 0.3 |
| quiet | Whole clip at 0.03 or 0.012; alternate notes at 0.06 or 0.03 |
| sustained | Two notes of 1.5–3 s |
| octave_change | Alternating notes an octave apart |
| slide | Glide of 2–5 semitones over 150–400 ms into each note |
| vibrato | 5.5 Hz vibrato of ±20, 35, 50 and 70 cents |

### Overall

The transcriber returned 139 notes for 112 reference notes.

| Metric | Score |
| --- | --- |
| Note precision | 0.660 |
| Note recall | 0.646 |
| Note F1 | 0.649 |
| Note F1 including offset | 0.649 |
| Note F1, 100 ms tolerance | 0.686 |
| Onset precision | 0.802 |
| Onset recall | 0.889 |
| Onset F1 | 0.817 |
| Onset F1, 100 ms tolerance | 0.856 |
| Raw pitch accuracy | 0.827 |
| Raw chroma accuracy | 0.909 |
| Voicing recall | 0.926 |
| Overall frame accuracy | 0.795 |

### By category

| Category | Note P | Note R | Note F1 | Onset F1 | Pitch acc. | Chroma acc. |
| --- | --- | --- | --- | --- | --- | --- |
| standard | 1.000 | 1.000 | 1.000 | 1.000 | 0.998 | 0.998 |
| quiet | 0.750 | 0.625 | 0.667 | 0.667 | 0.618 | 0.618 |
| sustained | 1.000 | 1.000 | 1.000 | 1.000 | 0.998 | 0.998 |
| octave_change | 0.375 | 0.375 | 0.375 | 0.833 | 0.495 | 0.988 |
| slide | 0.000 | 0.000 | 0.000 | 0.452 | 0.866 | 0.866 |
| vibrato | 0.833 | 0.875 | 0.850 | 0.950 | 0.988 | 0.988 |

- **Quiet:** the clip at level 0.012 produced no notes, consistent with the fixed silence threshold (RMS 0.008). Alternate notes 20 dB below their neighbours were dropped.
- **Octave changes:** about half the notes landed in the wrong octave, consistent with `_correct_octave_jumps`.
- **Slides:** 16 reference notes became 50. The target pitch is found only after the glide, so it misses the onset window.
- **Vibrato:** errors appeared only at ±70 cents.
- **Timing:** on a clean clip, notes began about 10–20 ms early and ended about 60 ms late. This lowers overall frame accuracy to 0.856 for standard clips.

## Known limitations

- Generated tones lack breath, consonants, drift, room sound and realistic noise.
- Four clips per category is too few for statistical confidence, and the overall score depends on the chosen mix of categories.
- Slide scores depend on the convention that a note starts at the beginning of its glide.
- Notes are separated by gaps; legato phrases and repeated notes without gaps are not covered.
- Frame metrics describe the final notes, so they include segmentation errors.
- Velocity and confidence are not evaluated.

## Reproduce

```bash
cd backend
python -m venv .venv
# Activate: .venv\Scripts\activate on Windows, source .venv/bin/activate elsewhere
pip install -r requirements-dev.txt
python -m benchmark.evaluate run
```

Compare `benchmark/output/results.json` with `benchmark/baseline-results.json`. `conditions.transcriber_source_sha256` identifies the transcriber source. On Linux with Python 3.12, `pip install -r requirements-ci.lock` gives the same versions CI uses. Different library versions or platforms may shift scores slightly.
