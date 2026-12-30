"""Deterministic synthetic stand-in for humming. Results on it are not real-world accuracy."""

import json
from pathlib import Path

import numpy as np
import soundfile as sf

from benchmark.dataset import SCHEMA_VERSION, octave_of, probe

GENERATOR_VERSION = 1
SEED = 20261230
LEAD_IN = 0.3
TAIL = 0.3
HARMONICS = (1.0, 0.45, 0.25, 0.12, 0.06)

MELODIES = (
    (55, 57, 59, 60, 62, 59),
    (60, 64, 62, 65, 64, 60),
    (50, 53, 57, 55, 53, 50),
    (67, 69, 71, 72, 71, 67),
)


def _render(notes, rate, rng, *, level=0.3, vibrato=0.0, noise=0.0005):
    total = notes[-1]["offset"] + TAIL
    audio = np.zeros(int(round(total * rate)))
    for n in notes:
        start, length = int(round(n["onset"] * rate)), n["offset"] - n["onset"]
        t = np.arange(int(round(length * rate))) / rate
        midi = np.full(t.size, float(n["pitch"]))
        if "slide_from" in n:
            midi = n["slide_from"] + (n["pitch"] - n["slide_from"]) * np.minimum(1.0, t / n["slide_seconds"])
        if vibrato:
            midi = midi + (vibrato / 100.0) * np.sin(2 * np.pi * 5.5 * t)
        phase = 2 * np.pi * np.cumsum(440.0 * 2 ** ((midi - 69) / 12)) / rate
        wave = sum(a * np.sin((k + 1) * phase) for k, a in enumerate(HARMONICS)) / sum(HARMONICS)
        envelope = np.minimum(1.0, np.minimum(t / 0.03, (length - t) / 0.03))
        audio[start : start + t.size] += n.get("_level", level) * envelope * wave
    return audio + noise * rng.standard_normal(audio.size)


def _sequence(pitches, length, gap):
    notes, cursor = [], LEAD_IN
    for pitch in pitches:
        notes.append({"pitch": pitch, "octave": octave_of(pitch), "onset": round(cursor, 3), "offset": round(cursor + length, 3)})
        cursor += length + gap
    return notes


def _cases():
    for i, melody in enumerate(MELODIES):
        rate = (22050, 44100, 48000, 44100)[i]
        yield f"standard_{i + 1}", "standard", rate, _sequence(melody, 0.4, 0.1), {}

        quiet = _sequence(melody, 0.4, 0.1)
        if i < 2:
            yield f"quiet_{i + 1}", "quiet", rate, quiet, {"level": (0.03, 0.012)[i], "noise": 0.0002}
        else:
            for n in quiet[1::2]:
                n["_level"] = (0.06, 0.03)[i - 2]
            yield f"quiet_{i + 1}", "quiet", rate, quiet, {}

        yield f"sustained_{i + 1}", "sustained", rate, _sequence(melody[:2], 1.5 + 0.5 * i, 0.2), {}

        low = melody[0] - 5
        yield f"octave_change_{i + 1}", "octave_change", rate, _sequence((low, low + 12, low, low + 12, low + 12, low), 0.45, 0.1), {}

        slides = _sequence(melody[:4], 0.8, 0.1)
        for n in slides:
            n["slide_from"] = n["pitch"] - (2, 3, 4, 5)[i]
            n["slide_seconds"] = (0.15, 0.2, 0.3, 0.4)[i]
        yield f"slide_{i + 1}", "slide", rate, slides, {}

        yield f"vibrato_{i + 1}", "vibrato", rate, _sequence(melody[:4], 0.8, 0.1), {"vibrato": (20.0, 35.0, 50.0, 70.0)[i]}


def generate(directory: Path, limit: int | None = None) -> Path:
    directory = Path(directory)
    (directory / "audio").mkdir(parents=True, exist_ok=True)
    entries = []
    for index, (rid, category, rate, notes, options) in enumerate(_cases()):
        if limit is not None and index >= limit:
            break
        rng = np.random.default_rng([SEED, index])
        path = directory / "audio" / f"{rid}.wav"
        sf.write(str(path), _render(notes, rate, rng, **options), rate, subtype="PCM_16")
        entries.append({
            "id": rid,
            "file": f"audio/{rid}.wav",
            **probe(path),
            "categories": [category],
            "metadata": {"generator": GENERATOR_VERSION, "seed": [SEED, index], **options},
            "notes": [{k: v for k, v in n.items() if not k.startswith("_")} for n in notes],
        })
    manifest = directory / "manifest.json"
    manifest.write_text(json.dumps({"schema_version": SCHEMA_VERSION, "kind": "synthetic", "name": f"synthetic-v{GENERATOR_VERSION}", "recordings": entries}, indent=2), encoding="utf-8")
    return manifest
