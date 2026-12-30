"""Checks on the bundled grand piano samples."""

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2] / "frontend" / "public" / "samples" / "salamander-v1"
pytestmark = pytest.mark.skipif(not ROOT.exists(), reason="frontend samples are not available")


@lru_cache
def manifest():
    return json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))


@lru_cache
def load(file, gain_db):
    audio, rate = sf.read(ROOT / file, always_2d=True)
    return audio * 10 ** (gain_db / 20), rate


def samples():
    return [(layer["id"], s) for layer in manifest()["layers"] for s in layer["samples"]]


def spectrum(audio, rate):
    seg = audio[int(0.1 * rate) : int(1.6 * rate)].mean(axis=1)
    size = 1 << 19
    return np.abs(np.fft.rfft(seg * np.hanning(len(seg)), size)), rate / size


def cents_error(s):
    audio, rate = load(s["file"], s["gainDb"])
    mag, step = spectrum(audio, rate)
    f0 = 440 * 2 ** ((s["root"] - 69) / 12)
    # The fundamental of low strings is weak, so measure a stronger partial.
    partial = 1 if f0 > 200 else 2 if f0 > 80 else 4
    lo, hi = int(f0 * partial * 0.96 / step), int(f0 * partial * 1.04 / step)
    measured = (lo + np.argmax(mag[lo:hi])) * step / partial
    return 1200 * np.log2(measured / f0) + s["tuneCents"]


def level_db(s):
    audio, rate = load(s["file"], s["gainDb"])
    return 10 * np.log10(np.mean(audio[: int(0.4 * rate)] ** 2))


def brightness(s):
    """Share of energy, in dB, above the fourth partial."""
    audio, rate = load(s["file"], s["gainDb"])
    head = audio[: rate // 2]
    power = (np.abs(np.fft.rfft(head, axis=0)) ** 2).sum(axis=1)
    freqs = np.fft.rfftfreq(len(head), 1 / rate)
    f0 = 440 * 2 ** ((s["root"] - 69) / 12)
    return float(10 * np.log10(power[freqs > 4.5 * f0].sum() / power.sum()))


def test_layers_cover_every_key_and_velocity():
    layers = manifest()["layers"]
    assert len(layers) == 4
    assert [v for layer in layers for v in range(layer["minVelocity"], layer["maxVelocity"] + 1)] == list(range(1, 128))
    for layer in layers:
        assert [k for s in layer["samples"] for k in range(s["low"], s["high"] + 1)] == list(range(21, 109))
    assert (ROOT / "LICENSE.txt").exists() and (ROOT / "CC-BY-3.0.txt").exists()


def test_samples_are_in_tune():
    errors = {s["file"]: round(cents_error(s), 1) for _, s in samples() if 36 <= s["root"] <= 96}
    assert max(abs(e) for e in errors.values()) < 25, errors


def test_levels_are_consistent_and_edges_are_clean():
    levels = []
    for _, s in samples():
        audio, rate = load(s["file"], s["gainDb"])
        assert audio.shape[1] == 2
        assert abs(len(audio) / rate - s["seconds"]) < 0.1
        peak = np.abs(audio).max()
        assert np.abs(audio[-int(0.01 * rate) :]).max() < peak * 0.01, s["file"]
        onset = np.argmax(np.abs(audio).max(axis=1) > peak * 0.05) / rate
        assert onset < 0.06, s["file"]
        if 36 <= s["root"] <= 96:
            levels.append(level_db(s))
    assert np.ptp(levels) < 6, (min(levels), max(levels))


def test_harder_layers_are_brighter():
    soft, *_, loud = manifest()["layers"]
    pairs = [(brightness(a), brightness(b)) for a, b in zip(soft["samples"], loud["samples"]) if 36 <= a["root"] <= 84]
    assert sum(b > a for a, b in pairs) >= len(pairs) - 1, pairs
