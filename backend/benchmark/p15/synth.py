"""Renders P1.5 cases. Vibrato delay and bends are applied only in this suite."""

import json
from pathlib import Path

import numpy as np
import soundfile as sf

from benchmark.dataset import sha256_file
from benchmark.v2.cases import TIMBRES
from benchmark.v2.schema import CURVE_HOP, SCHEMA_VERSION, Curves, write_curves
from benchmark.v2.synth import _drift, _gain, _noise, note_pitch, snap
from benchmark.p15.cases import SUITE_NAME, all_cases

GENERATOR_VERSION = 1


def _shape(n: dict, t: np.ndarray) -> np.ndarray:
    delay = n.get("vibrato_delay")
    midi = note_pitch({k: v for k, v in n.items() if k != "vibrato"} if delay else n, t)
    if delay and (v := n.get("vibrato")):
        midi = midi + np.where(t < delay, 0.0, v["depth_cents"] / 100 * np.sin(2 * np.pi * v["rate_hz"] * (t - delay)))
    if b := n.get("bend"):
        cents = np.zeros_like(t)
        start, rise, hold, fall = b["start"], b["rise"], b["hold"], b["fall"]
        up = (t >= start) & (t < start + rise)
        cents[up] = b["cents"] * (t[up] - start) / max(rise, 1e-6)
        held = (t >= start + rise) & (t < start + rise + hold)
        cents[held] = b["cents"]
        if fall:
            down = (t >= start + rise + hold) & (t < start + rise + hold + fall)
            cents[down] = b["cents"] * (1 - (t[down] - start - rise - hold) / fall)
        elif hold or rise:
            cents[t >= start + rise + hold] = b["cents"]
        midi = midi + cents / 100
    return midi


def render(case):
    rate = case.rate
    rng = np.random.default_rng(case.seed)
    size = snap(case.length, rate)
    audio = np.zeros(size)
    frames = int(np.ceil(size / rate / CURVE_HOP - 1e-9))
    grid = np.arange(frames) * CURVE_HOP
    c_midi, c_level = np.full(frames, np.nan), np.full(frames, np.nan)
    harm = np.array(TIMBRES[case.timbre])
    harm = harm / np.sqrt(np.sum(harm ** 2) / 2)
    annotated, phase0 = [], 0.0

    for i, src in enumerate(case.notes):
        a, b = snap(src["onset"], rate), snap(src["offset"], rate)
        n = {**src, "onset": a / rate, "offset": b / rate}
        joined_in = bool(n.get("legato"))
        joined_out = i + 1 < len(case.notes) and bool(case.notes[i + 1].get("legato"))
        t = np.arange(b - a) / rate
        midi = _shape(n, t)
        if case.drift_cents:
            midi = midi + _drift(n, t, case.drift_cents, rng)
        gain = _gain(n, t, case.fade, joined_in, joined_out)
        step = 2 * np.pi * 440 * 2 ** ((midi - 69) / 12) / rate
        phase = (phase0 if joined_in else 0.0) + np.cumsum(step)
        phase0 = phase[-1] % (2 * np.pi)
        wave = sum(h * np.sin((k + 1) * phase) for k, h in enumerate(harm)) * gain
        audio[a:b] += wave

        idx = np.flatnonzero((grid >= n["onset"]) & (grid < n["offset"]))
        pos = np.minimum(((grid[idx] - n["onset"]) * rate).astype(int), t.size - 1)
        c_midi[idx] = midi[pos]
        c_level[idx] = 20 * np.log10(np.maximum(gain[pos], 1e-6))
        n["level_dbfs"] = round(float(10 * np.log10(np.mean(wave ** 2))), 2)
        annotated.append(n)

    if case.noise_dbfs is not None:
        audio += _noise(case.noise, size, rate, rng) * 10 ** (case.noise_dbfs / 20)
    if audio.size and np.max(np.abs(audio)) >= 1.0:
        raise ValueError(f"{case.id}: audio clips")
    return audio, annotated, Curves(CURVE_HOP, c_midi, c_level)


def generate(directory: Path, cases=None) -> Path:
    directory = Path(directory)
    (directory / "audio").mkdir(parents=True, exist_ok=True)
    (directory / "curves").mkdir(parents=True, exist_ok=True)
    entries = []
    for case in all_cases() if cases is None else cases:
        audio, notes, curves = render(case)
        wav, cur = directory / "audio" / f"{case.id}.wav", directory / "curves" / f"{case.id}.json"
        sf.write(str(wav), audio, case.rate, subtype="PCM_16")
        write_curves(cur, curves)
        clean = [{k: v for k, v in n.items() if k not in ("bend", "vibrato_delay")} for n in notes]
        entries.append({
            "id": case.id, "file": f"audio/{case.id}.wav", "sha256": sha256_file(wav),
            "sample_rate": case.rate, "frames": len(audio),
            "category": case.category, "subcategory": case.subcategory, "negative": case.category == "negative",
            "curves": {"file": f"curves/{case.id}.json", "sha256": sha256_file(cur)},
            "metadata": {"generator": GENERATOR_VERSION, "seed": case.seed, "timbre": case.timbre, "noise": case.noise,
                         "noise_dbfs": case.noise_dbfs, "snr_db": case.snr_db, "tempo_bpm": case.tempo_bpm,
                         "drift_cents": case.drift_cents},
            "notes": clean,
        })
    manifest = directory / "manifest.json"
    manifest.write_text(json.dumps({"schema_version": SCHEMA_VERSION, "kind": "synthetic", "name": SUITE_NAME,
                                    "recordings": entries}, indent=1), encoding="utf-8")
    return manifest
