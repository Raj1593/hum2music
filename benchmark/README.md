# Humming transcription benchmark

Measures how closely the existing pYIN transcriber matches hand-labelled melodies. Synthetic and real results are always reported separately.

**Status: no real recordings have been supplied. Real-world accuracy evaluation is pending.** See [BASELINE.md](BASELINE.md) for synthetic results.

The extended suite is described in [V2.md](V2.md), with v1 results after the P1.2 octave fix in [p1.2-v1-results.json](p1.2-v1-results.json) and a recording plan in [COLLECTION_PLAN.md](COLLECTION_PLAN.md).

## Layout

```
benchmark/real/manifest.json        metadata, consent and reference notes
benchmark/real/example-entry.json   template for one entry (not evaluated)
benchmark/real/audio/               original WAV files (ignored by Git)
benchmark/real/consent-records/     signed consent (ignored by Git)
benchmark/output/                   generated clips and results (ignored by Git)
backend/benchmark/                  validation, metrics and runner
```

## Collecting 20–30 recordings

- Record uncompressed WAV, mono, 44.1 or 48 kHz, 16 or 24 bit. Each clip must be 0.12–60 s; 5–20 s works well.
- Include several performers across low and high voices, and more than one device.
- Aim for at least four clips in each category. A clip may have several.

| Category | Content |
| --- | --- |
| `standard` | Ordinary melody at a comfortable level |
| `quiet` | Soft humming throughout, or soft notes among louder ones |
| `sustained` | Notes held for 1.5 s or longer |
| `octave_change` | Leaps of an octave |
| `slide` | Glides into or between notes |
| `vibrato` | Deliberate vibrato |

## Adding a recording

Run commands from `backend/` after `pip install -r requirements-dev.txt`.

1. Obtain consent (below).
2. Copy the untouched WAV into `benchmark/real/audio/` under a neutral name such as `rec001.wav`.
3. Run `python -m benchmark.evaluate inspect ../benchmark/real/audio/rec001.wav` and copy `sha256`, `sample_rate`, `channels` and `duration_seconds`.
4. Add an entry based on `example-entry.json` to `recordings` in `manifest.json`.
5. Run `python -m benchmark.evaluate validate`.

The runner only reads recordings. It checks each SHA-256 before and after evaluation and stops if a file changed.

## Annotation

Annotate independently of the transcriber, for example in a DAW or with a separate pitch tool checked by ear. Correcting this transcriber's own output biases scores upward.

| Field | Meaning |
| --- | --- |
| `pitch` | MIDI number, 69 = A4 = 440 Hz. Fractions are allowed. Use the centre of the steady part. |
| `onset`, `offset` | Seconds from the start of the file. Notes must be ordered and must not overlap. |
| `octave` | Optional. Middle C (60) is octave 4. Must agree with `pitch`. |
| `slide_from`, `slide_seconds` | Optional. The note starts at `slide_from` at `onset` and glides to `pitch`. |

A glide into a note belongs to that note. Vibrato is one note at its centre pitch.

## Consent and ownership

Every real recording needs a `consent` block, and the validator rejects entries without one.

- `granted` and `date`: the performer agreed, in writing, before the recording was used.
- `owner`: who owns the recording. By default this is the performer.
- `license`: permitted use, for example `internal evaluation only`.
- `record_ref`: reference to the signed record in `real/consent-records/`.

The consent record should state the purpose (evaluating melody transcription), who can access the audio, how long it is kept, whether it may be shared or published, and how to withdraw. Training models or publishing audio needs explicit permission.

Use pseudonymous IDs in `manifest.json`, which is tracked by Git. Keep names and contact details only in the consent records. Store audio outside Git in access-controlled storage. On withdrawal, delete the audio, its manifest entry and any results that identify it.

Do not add recordings downloaded from the internet unless their licence covers this use. Do not record minors without a guardian's consent and an approved process.

## Running

```bash
cd backend
python -m benchmark.evaluate run
```

Results are written to `benchmark/output/results.json`. Use `--real <manifest>` for a dataset stored elsewhere.

## Metrics (mir_eval)

| Metric | Definition |
| --- | --- |
| `note_precision`, `note_recall`, `note_f1` | Onset within 50 ms and pitch within 50 cents |
| `note_f1_with_offset` | Also requires offset within 20% of the note length or 50 ms |
| `note_f1_100ms` | As `note_f1` with a 100 ms onset tolerance |
| `onset_precision`, `onset_recall`, `onset_f1`, `onset_f1_100ms` | Onset timing only, ignoring pitch |
| `raw_pitch_accuracy` | Share of voiced 10 ms frames within 50 cents |
| `raw_chroma_accuracy` | The same, ignoring octave |
| `voicing_recall`, `overall_accuracy` | Frame voicing and combined frame accuracy |

Frame metrics expand both note lists into contours, so they measure the final transcription. Averages weight each recording equally.
