"""Renders synthetic-v2 cases. Audio and reference curves come from the same per-note curves."""

import json
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

from benchmark.dataset import sha256_file
from benchmark.v2.cases import TIMBRES, Case, all_cases
from benchmark.v2.schema import CURVE_HOP, SCHEMA_VERSION, Curves, write_curves

GENERATOR_VERSION = 1
SUITE_NAME = f"synthetic-v2.{GENERATOR_VERSION}"


def snap(seconds: float, rate: int) -> int:
    return int(round(seconds * rate))


def note_pitch(n: dict, t: np.ndarray) -> np.ndarray:
    """Nominal pitch curve (glides and vibrato) at times t after the onset."""
    length = n["offset"] - n["onset"]
    midi = np.full(np.shape(t), n["pitch"], dtype=float)
    if g := n.get("glide_in"):
        midi += (g["pitch"] - n["pitch"]) * np.clip(1 - t / g["seconds"], 0, 1)
    if g := n.get("glide_out"):
        midi += (g["pitch"] - n["pitch"]) * np.clip(1 - (length - t) / g["seconds"], 0, 1)
    if v := n.get("vibrato"):
        midi += v["depth_cents"] / 100 * np.sin(2 * np.pi * v["rate_hz"] * t)
    return midi


def _drift(n, t, cents, rng):
    length = n["offset"] - n["onset"]
    knots = np.linspace(0, length, max(3, int(length / 0.25) + 2))
    return np.interp(t, knots, rng.uniform(-1, 1, knots.size) * cents / 100)


def _gain(n, t, fade, joined_in, joined_out):
    length = n["offset"] - n["onset"]
    gain = np.ones_like(t)
    if pts := n.get("dynamics"):
        xs, ys = zip(*pts)
        gain *= 10 ** (np.interp(t / length, xs, ys) / 20)
    if not joined_in:
        gain *= np.clip(t / fade, 0, 1)
    if not joined_out:
        gain *= np.clip((length - t) / fade, 0, 1)
    return gain * 10 ** (n["level_dbfs"] / 20)


def _noise(kind, size, rate, rng):
    if kind == "none":
        return np.zeros(size)
    if kind == "hum":
        t = np.arange(size) / rate
        x = sum(a * np.sin(2 * np.pi * 50 * k * t) for k, a in ((1, 1.0), (2, 0.6), (3, 0.4), (4, 0.2)))
    elif kind == "clicks":
        x = np.zeros(size)
        burst = rng.standard_normal(int(0.004 * rate)) * np.hanning(int(0.004 * rate))
        for pos in rng.integers(0, size - burst.size, 12):
            x[pos:pos + burst.size] += burst
    else:
        x = rng.standard_normal(size)
        if kind in ("pink", "brown"):
            spec = np.fft.rfft(x)
            f = np.maximum(np.fft.rfftfreq(size, 1 / rate), 20.0)
            x = np.fft.irfft(spec / f ** (0.5 if kind == "pink" else 1.0), size)
            x = sosfilt(butter(2, 40, "highpass", fs=rate, output="sos"), x)
    return x / np.sqrt(np.mean(x ** 2))


def render(case: Case):
    """Return (audio, annotated notes, reference curves)."""
    rate = case.rate
    rng = np.random.default_rng(case.seed)
    size = snap(case.length, rate)
    audio = np.zeros(size)
    frames = int(np.ceil(size / rate / CURVE_HOP - 1e-9))
    grid = np.arange(frames) * CURVE_HOP
    c_midi, c_level = np.full(frames, np.nan), np.full(frames, np.nan)
    harm = np.array(TIMBRES[case.timbre])
    harm = harm / np.sqrt(np.sum(harm ** 2) / 2)  # unit RMS
    annotated, phase0 = [], 0.0

    for i, src in enumerate(case.notes):
        a, b = snap(src["onset"], rate), snap(src["offset"], rate)
        n = {**src, "onset": a / rate, "offset": b / rate}
        joined_in = bool(n.get("legato"))
        joined_out = i + 1 < len(case.notes) and bool(case.notes[i + 1].get("legato"))
        t = np.arange(b - a) / rate
        midi = note_pitch(n, t)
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
        noise = _noise(case.noise, size, rate, rng) * 10 ** (case.noise_dbfs / 20)
        audio += noise
    if np.max(np.abs(audio)) >= 1.0:
        raise ValueError(f"{case.id}: audio clips")
    return audio, annotated, Curves(CURVE_HOP, c_midi, c_level)


def generate(directory: Path, cases: list[Case] | None = None) -> Path:
    directory = Path(directory)
    (directory / "audio").mkdir(parents=True, exist_ok=True)
    (directory / "curves").mkdir(parents=True, exist_ok=True)
    entries = []
    for case in all_cases() if cases is None else cases:
        audio, notes, curves = render(case)
        wav, cur = directory / "audio" / f"{case.id}.wav", directory / "curves" / f"{case.id}.json"
        sf.write(str(wav), audio, case.rate, subtype="PCM_16")
        write_curves(cur, curves)
        entries.append({
            "id": case.id, "file": f"audio/{case.id}.wav", "sha256": sha256_file(wav),
            "sample_rate": case.rate, "frames": len(audio),
            "category": case.category, "subcategory": case.subcategory, "negative": case.category == "negative",
            "curves": {"file": f"curves/{case.id}.json", "sha256": sha256_file(cur)},
            "metadata": {"generator": GENERATOR_VERSION, "seed": case.seed, "timbre": case.timbre, "noise": case.noise,
                         "noise_dbfs": case.noise_dbfs, "snr_db": case.snr_db, "tempo_bpm": case.tempo_bpm,
                         "drift_cents": case.drift_cents},
            "notes": notes,
        })
    manifest = directory / "manifest.json"
    manifest.write_text(json.dumps({"schema_version": SCHEMA_VERSION, "kind": "synthetic", "name": SUITE_NAME,
                                    "recordings": entries}, indent=1), encoding="utf-8")
    return manifest
