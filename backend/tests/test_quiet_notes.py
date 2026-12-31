"""P1.4.1 quiet-note detection.

These tests describe behaviour through the public transcription path, so they do not depend on
how the detector is implemented. All audio is synthetic and says nothing about real humming.

A quieter note that follows a louder note of the same pitch can still be dropped as a reverb
tail. That case is documented in docs/P1.4.1.md and is not asserted here.

quiet_note_baselines.json holds the output of the detector before P1.4.1. Do not regenerate it
to make a failing preservation test pass. Slide clips that P1.5 intentionally changed are compared
with p15_slide_snapshots.json. The pre-P1.4.1 snapshot file itself is left unchanged.
"""

import hashlib
import json
import tracemalloc
from dataclasses import asdict, replace
from pathlib import Path

import librosa
import numpy as np
import pytest
import soundfile as sf
from pydantic import ValidationError
from scipy.signal import fftconvolve

from app.audio import extract as extract_module
from app.audio import pitch as pitch_module
from app.audio.drone import detect_drone
from app.audio.extract import ExtractedNote, extract_midi_from_file
from app.audio.pitch import _energy_mask, hz_to_midi
from app.audio.preprocess import ABS_SILENCE_RMS, ANALYSIS_SR, _highpass, _remove_dc, load_mono, preprocess_audio
from app.audio.segment import segment_notes
from app.config import Settings
from benchmark import synthetic as v1_synth
from benchmark.v2 import adapter, cases as C, metrics as M, synth
from benchmark.v2.evaluate import TRANSCRIBE
from benchmark.v2.schema import RefNote

HERE = Path(__file__).parent
BASELINES = json.loads((HERE / "quiet_note_baselines.json").read_text(encoding="utf-8"))
CASES = {c.id: c for c in C.all_cases()}
SR = 22050
ONSET_TOLERANCE = 0.05  # same rule as recall_by_level in the v2 benchmark
OFFSET_TOLERANCE = 0.10
MELODY = [60, 64, 62, 65, 64, 60]
LOW_MELODY = [43, 45, 47, 43, 45, 47]  # G2-B2, 98-123 Hz
BELOW_40 = ["quiet_whole_long", "quiet_level_45", "quiet_level_55", "quiet_contrast_24", "quiet_contrast_30"]
PURE = (1.0,)
HARMONIC = (1.0, 0.5, 0.3, 0.2)
MAINS = (1.0, 0.6, 0.4, 0.2)


# ---------- signals ----------

def gain(dbfs):
    return 10 ** (dbfs / 20)


def at_level(x, dbfs):
    return x / np.sqrt(np.mean(x ** 2)) * gain(dbfs)


def case(name, notes, **kw):
    kw.setdefault("noise", "pink")
    kw.setdefault("timbre", "hum")
    kw.setdefault("noise_dbfs", -75.0)
    return C.Case(f"p141_{name}", "quiet", "p141", notes, **kw)


def render(c, extra=None):
    """Audio and reference notes. `extra(n)` adds a background signal of n samples."""
    audio, notes, _ = synth.render(c)
    if extra is not None:
        audio = audio + extra(len(audio))
    return audio, [RefNote(n["pitch"], n["onset"], n["offset"], n["level_dbfs"]) for n in notes]


def drone(hz, dbfs, harmonics=HARMONIC):
    def make(n):
        t = np.arange(n) / SR
        return at_level(sum(a * np.sin(2 * np.pi * hz * (k + 1) * t + k) for k, a in enumerate(harmonics)), dbfs)
    return make


def noise(kind, n, dbfs, seed=0):
    return at_level(synth._noise(kind, n, SR, np.random.default_rng(seed)), dbfs)


def transient(n, seconds=0.09, peak=0.9):
    out, size = np.zeros(n), int(seconds * SR)
    out[1000:1000 + size] = peak * np.hanning(size) * np.random.default_rng(0).uniform(-1, 1, size)
    return out


def contrast(name, depth, pitches=MELODY, length=0.45, **kw):
    """Alternate -20 dBFS notes with softer ones that sit 20 dB above the noise."""
    levels = [-20.0 if i % 2 == 0 else -20.0 - depth for i in range(len(pitches))]
    return case(name, C.seq(pitches, length, level=levels, **kw), noise_dbfs=-40.0 - depth)


def reverb_clip():
    audio, _ = render(case("reverb", C.seq(MELODY, 0.4, 0.6)))
    size = int(0.8 * SR)
    ir = np.random.default_rng(0).standard_normal(size) * np.exp(-6.9 * np.arange(size) / size)
    ir /= np.sqrt(np.sum(ir ** 2))
    return audio + 0.3 * fftconvolve(audio, ir)[:len(audio)]


def write(path, audio, rate=SR):
    sf.write(str(path), audio, rate, subtype="PCM_16")
    return path


def baseline_clip(directory, key):
    """Build the input for one entry of quiet_note_baselines.json."""
    source, name = key.split("/")
    path = Path(directory) / f"{source}_{name}.wav"
    if source == "sample":
        return HERE / "phase3_samples" / f"{name}.wav"
    if source == "v2":
        audio, _, _ = synth.render(CASES[name])
        return write(path, audio, CASES[name].rate)
    if source == "v1":
        for i, (rid, _, rate, notes, options) in enumerate(v1_synth._cases()):
            if rid == name:
                return write(path, v1_synth._render(notes, rate, np.random.default_rng([v1_synth.SEED, i]), **options), rate)
    if key == "custom/reverb_0.8s":
        return write(path, reverb_clip())
    raise KeyError(key)


# ---------- running and scoring ----------

class Runner:
    def __init__(self, directory):
        self.directory, self.cache, self.count = directory, {}, 0

    def clip(self, c, extra=None):
        audio, ref = render(c, extra)
        self.count += 1
        return write(self.directory / f"clip{self.count}.wav", audio, c.rate), ref

    def run(self, c, extra=None):
        path, ref = self.clip(c, extra)
        return ref, transcribe(path)

    def benchmark(self, cid):
        if cid not in self.cache:
            self.cache[cid] = self.run(CASES[cid])
        return self.cache[cid]


@pytest.fixture(scope="module")
def runner(tmp_path_factory):
    return Runner(tmp_path_factory.mktemp("quiet_notes"))


def transcribe(path):
    return extract_midi_from_file(path, **TRANSCRIBE)


def pairs(ref, result):
    return M.matched_pairs(ref, adapter.adapt(result, ExtractedNote).notes, ONSET_TOLERANCE)


def describe(result):
    return [(n.note, n.start, n.duration) for n in result.notes]


def assert_exact(ref, result, offset=True):
    """Every reference note is found, on time, with nothing extra."""
    found = pairs(ref, result)
    assert len(found) == len(ref) == len(result.notes), describe(result)
    if offset:
        for i, j in found:
            n = result.notes[j]
            assert abs(n.start + n.duration - ref[i].offset) <= OFFSET_TOLERANCE, describe(result)


def assert_no_notes(result):
    assert result.notes == [], describe(result)


def is_silent(result):
    return [s.reason for s in result.analysis.uncertain_sections] == ["silence"]


NOTE_CORE = ("note", "name", "start", "duration", "velocity", "confidence", "midi_float", "cents_offset", "uncertain")
SLIDE_SNAPSHOTS = json.loads((HERE / "p15_slide_snapshots.json").read_text(encoding="utf-8"))["snapshots"]


def snapshot(result):
    data = asdict(result)
    for note in data["notes"]:
        for key in list(note):
            if key not in NOTE_CORE:
                note.pop(key)
    return json.loads(json.dumps(data))


def fake_pyin(monkeypatch, probability):
    """Keep pYIN's pitch decisions and replace its voicing probability on voiced frames."""
    original = librosa.pyin

    def patched(*args, **kwargs):
        f0, flag, prob = original(*args, **kwargs)
        voiced = np.isfinite(f0)
        return f0, flag, np.where(voiced, probability(voiced), prob)

    monkeypatch.setattr(librosa, "pyin", patched)


def held(level=-50.0, length=1.5):
    return case(f"held{level}", [C.note(60, 0.4, length, level)], noise_dbfs=level - 25)


# ---------- 1. low-level admission ----------

@pytest.mark.parametrize("level, rate", [(-45, 22050), (-50, 44100), (-55, 22050)])
def test_quiet_melody_is_detected(runner, level, rate):
    c = case(f"level{-level}", C.seq(MELODY, level=level), rate=rate, noise_dbfs=level - 20)
    assert_exact(*runner.run(c))


def test_quiet_low_register_melody_is_detected(runner):
    assert_exact(*runner.run(case("low50", C.seq([40, 43, 45, 47], level=-50), noise_dbfs=-70)))


def test_quiet_vibrato_is_detected(runner):
    notes = C.seq([55, 60, 64], 1.0, level=-50, vibrato={"rate_hz": 5.5, "depth_cents": 40})
    assert_exact(*runner.run(case("vib50", notes, noise_dbfs=-70)))


@pytest.mark.parametrize("pitch", [44, 55])
def test_quiet_held_note_is_kept(runner, pitch):
    """A 3 s note with short padding on both sides is melody, even in the drone register."""
    assert_exact(*runner.run(case(f"held3_{pitch}", [C.note(pitch, 0.3, 3.0, -50)], noise_dbfs=-70)))


def test_short_phrase_in_long_recording(runner):
    c = case("sparse", C.seq([60, 64], 0.5, 0.15, start=9.0, level=-35), duration=20.0, noise_dbfs=-65)
    path, ref = runner.clip(c)
    assert preprocess_audio(*load_mono(path)).rms < ABS_SILENCE_RMS
    assert_exact(ref, transcribe(path))


def test_melody_just_above_admission_floor_is_detected(runner):
    assert_exact(*runner.run(case("floor_above", C.seq(MELODY[:3], 0.5, level=-57), noise_dbfs=-85)))


def test_audio_well_below_admission_floor_stays_silent(runner):
    _, result = runner.run(case("floor_below", C.seq(MELODY[:3], 0.5, level=-66), noise_dbfs=-90))
    assert_no_notes(result)
    assert is_silent(result)


# ---------- 2. voiced evidence ----------

def test_low_level_audio_needs_confident_pitch(runner, monkeypatch):
    """Stable pitch alone is not enough in a low-level recording."""
    fake_pyin(monkeypatch, lambda voiced: np.full(voiced.size, 0.2))
    assert_no_notes(runner.run(held())[1])


def test_moderate_confidence_is_enough(runner, monkeypatch):
    fake_pyin(monkeypatch, lambda voiced: np.full(voiced.size, 0.35))
    assert_exact(*runner.run(held()))


def _confident_frames(pattern):
    """Lay a pattern of confident frames over the middle of the voiced region."""
    def make(voiced):
        idx = np.flatnonzero(voiced)
        start = idx[len(idx) // 2] - len(pattern) // 2
        prob = np.full(voiced.size, 0.1)
        prob[start:start + len(pattern)][np.asarray(pattern, dtype=bool)] = 0.6
        return prob
    return make


def test_brief_confident_evidence_is_rejected(runner, monkeypatch):
    fake_pyin(monkeypatch, _confident_frames([1] * 5))  # about 60 ms
    assert_no_notes(runner.run(held())[1])


def test_sustained_confident_evidence_is_accepted(runner, monkeypatch):
    fake_pyin(monkeypatch, _confident_frames([1] * 20))  # about 230 ms
    assert [n.note for n in runner.run(held())[1].notes] == [60]


def test_scattered_confident_frames_are_rejected(runner, monkeypatch):
    fake_pyin(monkeypatch, _confident_frames(([1] * 3 + [0] * 10) * 6))
    assert_no_notes(runner.run(held())[1])


def test_short_dropouts_do_not_break_evidence(runner, monkeypatch):
    fake_pyin(monkeypatch, _confident_frames([1] * 5 + [0] * 2 + [1] * 5 + [0] * 2 + [1] * 5))
    assert [n.note for n in runner.run(held())[1].notes] == [60]


# ---------- 3. soft notes beside loud ones ----------

@pytest.mark.parametrize("depth", [18, 24, 30])
def test_soft_notes_between_loud_notes(runner, depth):
    assert_exact(*runner.run(contrast(f"contrast{depth}", depth)))


@pytest.mark.parametrize("name, pitches, length, kw", [
    ("low", LOW_MELODY, 0.45, {}),
    ("short", MELODY, [0.45, 0.2] * 3, {}),
    ("vibrato", MELODY, 0.8, {"vibrato": {"rate_hz": 5.5, "depth_cents": 40}}),
    ("repeated", [60] * 6, 0.45, {}),
    ("octaves", [55, 67] * 3, 0.45, {}),
], ids=["low", "short", "vibrato", "repeated", "octaves"])
def test_soft_note_variants(runner, name, pitches, length, kw):
    assert_exact(*runner.run(contrast(f"contrast_{name}", 24, pitches, length, **kw)))


def test_melody_after_loud_transient(runner):
    c = case("after_transient", C.seq(MELODY, start=0.6, level=-40), noise="white", noise_dbfs=-80)
    assert_exact(*runner.run(c, transient))


# ---------- 4. rejection ----------

@pytest.mark.parametrize("kind", ["white", "pink", "brown", "clicks"])
def test_low_level_noise_is_rejected(runner, kind):
    assert_no_notes(runner.run(case(f"noise_{kind}", [], noise=kind, noise_dbfs=-50, duration=6.0))[1])


def test_noise_bursts_are_rejected(tmp_path):
    t = np.arange(6 * SR) / SR
    audio = noise("pink", t.size, -50) * (0.05 + ((t % 0.8) < 0.3))
    assert_no_notes(transcribe(write(tmp_path / "bursts.wav", audio)))


@pytest.mark.parametrize("hz", [50, 60])
def test_mains_hum_is_rejected(runner, hz):
    assert_no_notes(runner.run(case(f"mains{hz}", [], duration=6.0), drone(hz, -50, MAINS))[1])


@pytest.mark.parametrize("harmonics", [PURE, HARMONIC], ids=["pure", "harmonic"])
@pytest.mark.parametrize("hz", [100, 120])
def test_lone_steady_tone_is_kept_as_a_note(runner, hz, harmonics):
    """Without other melody a steady tone is ambiguous, so it is preserved."""
    _, result = runner.run(case(f"drone{hz}", [], noise_dbfs=-70, duration=6.0), drone(hz, -50, harmonics))
    assert len(result.notes) == 1, describe(result)
    assert abs(result.notes[0].midi_float - hz_to_midi(float(hz))) <= 0.5 and result.notes[0].duration > 5.5


@pytest.mark.parametrize("noise_dbfs", [None, -70.0])
def test_silence_stays_silent(runner, noise_dbfs):
    _, result = runner.run(case("silence", [], noise_dbfs=noise_dbfs, duration=4.0))
    assert_no_notes(result)
    assert is_silent(result)


def test_long_pauses_around_quiet_note_add_nothing(runner):
    c = case("pause", [C.note(60, 5.0, 0.8, -35)], duration=12.0, noise="brown", noise_dbfs=-55)
    assert_exact(*runner.run(c))


@pytest.mark.parametrize("snr", [15, 30])
def test_noise_between_loud_notes_adds_nothing(runner, snr):
    c = case(f"between{snr}", [C.note(60, 1.0, 0.8), C.note(64, 5.0, 0.8)], duration=8.0, noise_dbfs=-20.0 - snr)
    assert_exact(*runner.run(c))


@pytest.mark.parametrize("background", ["noise", "drone"])
def test_quiet_background_after_loud_transient_is_rejected(tmp_path, background):
    n = 6 * SR
    bed = noise("pink", n, -45) if background == "noise" else drone(100, -45)(n) + noise("pink", n, -70)
    assert_no_notes(transcribe(write(tmp_path / "after.wav", bed + transient(n))))


def test_drone_under_loud_notes_adds_nothing(runner):
    c = case("drone_under_loud", [C.note(60, 1.0, 0.8), C.note(64, 5.0, 0.8)], duration=8.0)
    assert_exact(*runner.run(c, drone(110, -45)))


# ---------- 5. melody over a drone ----------

@pytest.mark.parametrize("ratio", [10, 0, -6])
@pytest.mark.parametrize("hz", [100, 120])
def test_melody_over_drone(runner, hz, ratio):
    """`ratio` is the melody level relative to the drone in dB."""
    level = -52 if ratio < 0 else -48
    c = case(f"over{hz}_{ratio}", C.seq(C.M1, 0.5, 0.15, start=0.5, level=level), duration=5.0)
    path, ref = runner.clip(c, drone(hz, level - ratio))
    assert preprocess_audio(*load_mono(path)).rms < ABS_SILENCE_RMS
    assert_exact(ref, transcribe(path))


@pytest.mark.parametrize("hz", [100, 120])
def test_low_register_melody_over_drone(runner, hz):
    c = case(f"over_low{hz}", C.seq([45, 47, 48, 50, 48, 47], 0.5, 0.15, start=0.5, level=-48), duration=5.0)
    assert_exact(*runner.run(c, drone(hz, -54)))


# ---------- 6. benchmark targets ----------

def test_benchmark_notes_below_minus_40_dbfs(runner):
    total = hits = 0
    for cid in BELOW_40:
        ref, result = runner.benchmark(cid)
        found = {i for i, _ in pairs(ref, result)}
        quiet = [i for i, n in enumerate(ref) if n.level_dbfs < -40]
        total += len(quiet)
        hits += sum(i in found for i in quiet)
        assert len(result.notes) <= len(ref), (cid, describe(result))
    assert total == 30
    assert hits >= 29


def test_benchmark_18_db_contrast_onsets(runner):
    assert_exact(*runner.benchmark("quiet_contrast_18"))


# ---------- 7. preservation ----------

def test_silence_limit_is_unchanged():
    assert ABS_SILENCE_RMS == 0.008


@pytest.mark.parametrize("peak, floor, threshold", [
    (0.5, 0.001, 0.06),    # 0.12 * peak
    (0.5, 0.1, 0.22),      # 2.2 * floor
    (0.5, 0.3, 0.09),      # 0.18 * peak when the floor is not noise
    (0.05, 0.001, 0.012),  # absolute minimum
])
def test_energy_mask_thresholds_are_unchanged(peak, floor, threshold):
    rms = np.array([peak] * 20 + [threshold * 0.99, threshold * 1.01])
    assert _energy_mask(rms, floor).tolist() == [True] * 20 + [False, True]


def group_of(key):
    source, name = key.split("/")
    return f"{source}/{name.split('_')[0]}" if source in ("v1", "v2") else source


@pytest.mark.parametrize("group", list(dict.fromkeys(map(group_of, BASELINES["snapshots"]))))
def test_normal_recordings_are_unchanged(tmp_path, group):
    keys = [k for k in BASELINES["snapshots"] if group_of(k) == group]
    expected = {k: SLIDE_SNAPSHOTS[k] if k in SLIDE_SNAPSHOTS else BASELINES["snapshots"][k] for k in keys}
    assert {k: snapshot(transcribe(baseline_clip(tmp_path, k))) for k in expected} == expected


def test_benchmark_false_notes_do_not_increase(tmp_path):
    limits = BASELINES["max_false_notes"]
    counts = {k: len(transcribe(baseline_clip(tmp_path, k)).notes) for k in limits}
    assert {k: n for k, n in counts.items() if n > limits[k]} == {}


# ---------- 8. parity ----------

@pytest.mark.parametrize("name", ["melody", "drone"])
def test_adapter_matches_transcriber_on_low_level_audio(runner, monkeypatch, name):
    if name == "melody":
        path, _ = runner.clip(case("parity", C.seq(MELODY, level=-50), noise_dbfs=-70))
    else:
        c = case("parity_drone", C.seq(C.M1, 0.5, 0.15, start=0.5, level=-50), duration=5.0, noise_dbfs=-68)
        path, _ = runner.clip(c, drone(100, -50))

    seen = []
    original = extract_module.track_pitch

    def spy(*args, **kwargs):
        seen.append(original(*args, **kwargs))
        return seen[-1]

    monkeypatch.setattr(extract_module, "track_pitch", spy)
    result = transcribe(path)
    assert result.notes and len(seen) == 1

    track = adapter.track(path, TRANSCRIBE)
    assert track is not None
    for field in ("times", "midi", "voiced", "confidence", "f0_hz", "rms"):
        np.testing.assert_array_equal(getattr(track, field), getattr(seen[0], field), err_msg=field)
    assert [asdict(n) for n in segment_notes(track)] == [asdict(n) for n in result.notes]


# ---------- 9. drone safety ----------

DRONE_CASES = [(hz, ratio) for hz in (100, 120) for ratio in (6, 0, -6)]


def over_drone(name, hz, ratio, build):
    level = -52 if ratio < 0 else -48
    return case(f"{name}{hz}_{ratio}", build(level), duration=5.0), drone(hz, level - ratio)


def covered(ref, result):
    """Reference notes matched on fractional pitch with at least 0.25 s of overlap."""
    return sum(
        any(abs(n.midi_float - r.pitch) <= 0.5 and min(n.start + n.duration, r.offset) - max(n.start, r.onset) >= 0.25
            for n in result.notes)
        for r in ref
    )


def stray(ref, result):
    return [n for n in result.notes if not any(n.start < r.offset and n.start + n.duration > r.onset for r in ref)]


def analysis_copy(c, extra=None):
    audio, _ = render(c, extra)
    return _highpass(_remove_dc(audio.astype(np.float32)), SR)


@pytest.mark.parametrize("hz, ratio", DRONE_CASES)
def test_melody_crossing_drone(runner, hz, ratio):
    r = round(hz_to_midi(float(hz)))
    ref, result = runner.run(*over_drone("cross", hz, ratio, lambda lv: C.seq([r - 2, r - 1, r, r + 1, r + 2, r], 0.5, 0.15, 0.5, lv)))
    assert len(pairs(ref, result)) >= 5 and len(result.notes) <= 6, describe(result)


@pytest.mark.parametrize("detune", [0.0, 0.2])
@pytest.mark.parametrize("hz, ratio", DRONE_CASES)
def test_notes_on_drone_frequency(runner, hz, ratio, detune):
    m = hz_to_midi(float(hz))
    pitches = [m - 2, m + detune, m + 3, m - detune, m + 5]
    ref, result = runner.run(*over_drone("on", hz, ratio, lambda lv: C.seq(pitches, 0.5, 0.15, 0.5, lv)))
    assert covered(ref, result) >= 4 and not stray(ref, result), describe(result)


@pytest.mark.parametrize("hz, ratio", DRONE_CASES)
def test_glide_through_drone(runner, hz, ratio):
    r = round(hz_to_midi(float(hz)))
    build = lambda lv: [C.note(r + 1, 0.5 + 1.3 * i, 1.0, lv, glide_in={"pitch": r - 1, "seconds": 0.3}) for i in range(3)]
    ref, result = runner.run(*over_drone("glide", hz, ratio, build))
    assert covered(ref, result) == 3 and not stray(ref, result), describe(result)


@pytest.mark.parametrize("hz, ratio", DRONE_CASES)
def test_notes_an_octave_above_drone(runner, hz, ratio):
    r = round(hz_to_midi(float(hz)))
    build = lambda lv: C.seq([r + 12, r + 14, r + 12, r + 17, r + 12], 0.5, 0.15, 0.5, lv)
    assert_exact(*runner.run(*over_drone("octave", hz, ratio, build)))


@pytest.mark.parametrize("drift", [0, 10])
@pytest.mark.parametrize("pad", [0.15, 0.3])
@pytest.mark.parametrize("pitch, length", [(43, 2.0), (45, 4.0), (47, 3.0)])
def test_held_low_note_is_not_a_drone(runner, pitch, length, pad, drift):
    c = case(f"hold{pitch}", [C.note(pitch, pad, length, -50)], duration=length + 2 * pad, noise_dbfs=-70, drift_cents=drift)
    assert detect_drone(analysis_copy(c), SR) is None
    assert_exact(*runner.run(c))


@pytest.mark.parametrize("pitch", [43, 45, 47])
def test_drifting_edge_to_edge_note_is_not_subtracted(pitch):
    for seed in range(3):
        c = case(f"drift{seed}", [C.note(pitch, 0, 4, -50)], duration=4.0, drift_cents=20)
        assert detect_drone(analysis_copy(c), SR) is None


def test_drone_removal_leaves_input_untouched(runner):
    c, bed = over_drone("safe", 100, 0, lambda lv: C.seq(C.M1, 0.5, 0.15, 0.5, lv))
    x = analysis_copy(c, bed)
    before = x.copy()
    model = detect_drone(x, SR)
    assert model is not None and abs(model.fundamental_hz - 100) < 0.1
    np.testing.assert_array_equal(x, before)
    assert not np.shares_memory(model.residual, x)

    path, _ = runner.clip(c, bed)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    audio, rate = load_mono(path)
    original = audio.copy()
    prepared = preprocess_audio(audio, rate)
    assert prepared.low_level and prepared.drone_hz is not None
    np.testing.assert_array_equal(audio, original)
    transcribe(path)
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest


def test_declined_removal_uses_unmodified_audio():
    c = case("declined", C.seq(MELODY, level=-50), noise_dbfs=-70)
    audio = render(c)[0].astype(np.float32)
    prepared = preprocess_audio(audio, SR)
    assert prepared.low_level and prepared.drone_hz is None and prepared.fallback_samples is None
    x = analysis_copy(c)
    np.testing.assert_allclose(prepared.samples, x / np.abs(x).max() * 0.89, atol=1e-6)


def test_lone_tone_over_noise_is_kept(runner):
    """The residual passes admission, but holds no melody, so removal is undone."""
    path, _ = runner.clip(case("lone_noisy", [], noise="white", noise_dbfs=-58, duration=6.0), drone(220, -46, PURE))
    assert preprocess_audio(*load_mono(path)).fallback_samples is not None
    assert [n.note for n in transcribe(path).notes] == [57]


def test_failed_removal_falls_back_to_original_audio():
    """If the drone still fills the residual, the untouched audio is tracked."""
    leftover = preprocess_audio(render(case("left", [C.note(43, 0.15, 2.8, -50)], duration=3.0, noise_dbfs=-70))[0].astype(np.float32), SR)
    fallback = preprocess_audio(render(case("back", [C.note(60, 1.0, 1.0, -50)], duration=3.0, noise_dbfs=-70))[0].astype(np.float32), SR)
    track = pitch_module.track_pitch(leftover.samples, SR, low_level=True, drone_hz=98.0, fallback_audio=fallback.samples)
    assert [n.note for n in segment_notes(track)] == [60]


# ---------- 10. reverb ----------

REVERBS = [(rt, wet) for rt in (1.2, 2.0, 3.0) for wet in (0.3, 0.6)]
REVERB_MELODIES = [MELODY, C.M3]


def with_reverb(audio, seconds, wet, seed):
    size = int(seconds * SR)
    ir = np.random.default_rng(seed).standard_normal(size) * np.exp(-6.9 * np.arange(size) / size)
    ir /= np.sqrt(np.sum(ir ** 2))
    return audio + wet * fftconvolve(audio, ir)[:len(audio)]


def reverb_cases(levels):
    for melody in REVERB_MELODIES:
        c = case("rvq" if levels == -48 else "rvm", C.seq(melody, 0.5, 1.0, level=levels), duration=11.0, noise_dbfs=-80)
        audio, ref = render(c)
        for seed in (0, 1):
            yield audio, ref, seed


def without_recovery(monkeypatch, path):
    with monkeypatch.context() as m:
        m.setattr(pitch_module, "_recover_quiet_frames", lambda audio, rate, rms, *rest: np.zeros(rms.shape, dtype=bool))
        return transcribe(path)


@pytest.mark.parametrize("seconds, wet", REVERBS)
def test_reverb_on_quiet_notes_adds_nothing(tmp_path, seconds, wet):
    for audio, ref, seed in reverb_cases(-48):
        result = transcribe(write(tmp_path / "rv.wav", with_reverb(audio, seconds, wet, seed)))
        assert_exact(ref, result, offset=False)


@pytest.mark.parametrize("seconds, wet", REVERBS)
def test_reverb_on_loud_notes_is_unchanged(tmp_path, monkeypatch, seconds, wet):
    for audio, _, seed in reverb_cases(-48):
        path = write(tmp_path / "rv.wav", with_reverb(audio, seconds, wet, seed) * gain(28))
        assert snapshot(transcribe(path)) == snapshot(without_recovery(monkeypatch, path))


def unmatched(ref, result):
    """Notes that are not the first one found for some reference note."""
    seen, extra = set(), 0
    for n in result.notes:
        hit = [i for i, r in enumerate(ref) if abs(n.midi_float - r.pitch) <= 0.5 and r.onset - 0.1 <= n.start < r.offset - 0.1]
        if hit and hit[0] not in seen:
            seen.add(hit[0])
        else:
            extra += 1
    return extra


@pytest.mark.parametrize("seconds, wet", REVERBS)
def test_reverb_on_mixed_levels_adds_nothing(tmp_path, monkeypatch, seconds, wet):
    for audio, ref, seed in reverb_cases([-20, -44] * 3):
        path = write(tmp_path / "rv.wav", with_reverb(audio, seconds, wet, seed))
        assert unmatched(ref, transcribe(path)) <= unmatched(ref, without_recovery(monkeypatch, path))


@pytest.mark.parametrize("notes", [
    C.seq([60] * 4, 0.4, 0.15, level=-48),
    C.seq([60] * 4, 0.4, 0.06, level=-48),
    C.seq([60] * 4, 0.4, 0.15, level=[-45, -55, -45, -55]),
    C.seq([60] * 4, 0.4, 0.15, level=[-45, -57, -45, -57]),
    C.seq([55, 60], 2.0, 0.3, level=-45, dynamics=[[0, 0], [1, -12]]),
], ids=["repeated", "repeated-close", "softer-10", "softer-12", "diminuendo"])
def test_reverb_guard_keeps_dry_durations(runner, monkeypatch, notes):
    path, ref = runner.clip(case("dry", notes, noise_dbfs=-85))
    track = adapter.track(path, TRANSCRIBE)
    guarded = segment_notes(track)
    with monkeypatch.context() as m:
        m.setattr(pitch_module, "_is_reverb_tail", lambda *args: False)
        plain = segment_notes(replace(adapter.track(path, TRANSCRIBE), guarded=None))
    assert len(guarded) == len(ref)
    assert guarded == plain


# ---------- 11. tonal transients ----------

REGISTERS = [40, 48, 60, 72, 84]


def bursts(pitch, lengths, lead=None):
    """Short events one second apart, optionally after a loud lead-in note."""
    level = -48 if lead is None else -44
    notes = [] if lead is None else [C.note(lead, 0.3, 0.6, -20)]
    notes += [C.note(pitch, 1.2 + i, ms / 1000, level) for i, ms in enumerate(lengths)]
    return case(f"burst{pitch}", notes, duration=1.5 + len(lengths), noise_dbfs=level - 27, fade=0.005)


@pytest.mark.parametrize("after_loud", [False, True])
@pytest.mark.parametrize("pitch", REGISTERS)
def test_short_tonal_bursts_are_rejected(runner, pitch, after_loud):
    lead = pitch + 5 if after_loud else None
    _, result = runner.run(bursts(pitch, [20, 40, 60, 80], lead))
    assert [n.note for n in result.notes] == ([lead] if after_loud else []), describe(result)


@pytest.mark.parametrize("after_loud", [False, True])
@pytest.mark.parametrize("pitch", REGISTERS)
def test_short_notes_survive_burst_rejection(runner, pitch, after_loud):
    lead = pitch + 5 if after_loud else None
    ref, result = runner.run(bursts(pitch, [60, 150, 200], lead))
    kept = [r for r in ref if r.offset - r.onset > 0.1]
    assert len(pairs(kept, result)) == len(kept) == len(result.notes), describe(result)


# ---------- 12. scope of the segmentation guard ----------

def split_track(runner):
    """A normal-level track whose segmentation splits a note at an energy dip."""
    path, _ = runner.clip(case("split", C.seq([60, 60], 0.5, 0.05, level=[-20, -34]), noise_dbfs=-80))
    return adapter.track(path, TRANSCRIBE)


def test_normal_path_marks_no_guarded_frames(tmp_path):
    for key in ("v1/standard_1", "v2/timing_repeated", "v2/quiet_contrast_12", "custom/reverb_0.8s"):
        assert not adapter.track(baseline_clip(tmp_path, key), TRANSCRIBE).guarded.any(), key


def test_segmentation_guard_ignores_unguarded_frames(runner, monkeypatch):
    track = split_track(runner)
    plain = segment_notes(replace(track, guarded=None))
    assert len(plain) == 2
    monkeypatch.setattr(pitch_module, "TAIL_MIN_RISE_DB", 1e9)  # would merge any guarded tail
    assert segment_notes(replace(track, guarded=np.zeros_like(track.voiced))) == plain
    elsewhere = np.zeros_like(track.voiced)
    elsewhere[:5] = True
    assert segment_notes(replace(track, guarded=elsewhere)) == plain
    assert len(segment_notes(replace(track, guarded=track.voiced.copy()))) == 1


def test_recovery_leaves_separate_loud_notes_alone(runner, monkeypatch):
    path, _ = runner.clip(CASES["quiet_contrast_24"])
    loud = lambda r: [n for n in r.notes if n.velocity > 60]
    before, after = loud(without_recovery(monkeypatch, path)), loud(transcribe(path))
    assert len(before) == 3 and before == after


# ---------- 13. joined and closely spaced soft notes ----------

SEMITONES = [60, 61, 62, 63, 62, 61]
JOINED_TOLERANCE = 0.10  # the loud neighbour masks the first ~50 ms of a joined soft note


def joined(name, pitches=MELODY, length=0.5, soft=-44, snr=20):
    """Six notes without breaks, alternating between -20 dBFS and `soft`."""
    notes = C.legato(pitches, length)
    for i, n in enumerate(notes):
        n["level_dbfs"] = -20.0 if i % 2 == 0 else float(soft)
    return case(name, notes, noise_dbfs=float(soft - snr))


def spaced(name, pitches, gap, snr):
    return case(name, C.seq(pitches, 0.45, gap, level=[-20, -44] * 3), noise_dbfs=-44.0 - snr)


def assert_all_notes(ref, result, tolerance=JOINED_TOLERANCE):
    """Every reference note is present in order, close to its onset, with nothing extra."""
    assert [n.note for n in result.notes] == [round(r.pitch) for r in ref], describe(result)
    for n, r in zip(result.notes, ref):
        assert abs(n.start - r.onset) <= tolerance, describe(result)


def test_joined_soft_notes_are_not_taken_for_reverb(runner):
    """The reported case: the last of three soft notes was dropped as a reverb tail."""
    assert_all_notes(*runner.run(joined("lg")))


@pytest.mark.parametrize("name, pitches, length, soft, snr", [
    ("L1.1", C.M1, 0.37, -44, 20),
    ("L2.0", C.M3, 0.5, -44, 20),
    ("L2.2", C.M3, 0.5, -40, 20),
    ("L3.1", LOW_MELODY, 0.37, -44, 20),
    ("L3.5", LOW_MELODY, 0.8, -44, 30),
    ("L4.0", SEMITONES, 0.5, -44, 20),
    ("L4.4", SEMITONES, 0.5, -44, 12),
    ("L5.2", [72, 76, 74, 79, 76, 72], 0.5, -40, 20),
])
def test_joined_soft_note_variants(runner, name, pitches, length, soft, snr):
    assert_all_notes(*runner.run(joined(name, pitches, length, soft, snr)))


@pytest.mark.parametrize("name, pitches, gap, snr", [
    ("s", MELODY, 0.04, 10),
    ("P0_0.02_10", MELODY, 0.02, 10),
    ("P0_0.06_12", MELODY, 0.06, 12),
    ("P0_0.08_20", MELODY, 0.08, 20),
    ("P1_0.02_20", C.M1, 0.02, 20),
    ("P1_0.04_10", C.M1, 0.04, 10),
    ("P2_0.04_10", C.M3, 0.04, 10),
    ("P3_0.06_20", LOW_MELODY, 0.06, 20),
    ("P4_0.06_12", SEMITONES, 0.06, 12),
])
def test_soft_notes_after_short_gaps(runner, name, pitches, gap, snr):
    assert_all_notes(*runner.run(spaced(name, pitches, gap, snr)))


# ---------- 14. resource use and analysis rate ----------

def test_drone_fit_memory_on_long_clip():
    n = 20 * SR
    audio = (drone(100, -50)(n) + noise("pink", n, -75)).astype(np.float32)
    tracemalloc.start()
    try:
        model = detect_drone(audio, SR)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert model is not None
    assert peak < 80 * 2**20, f"{peak / 2**20:.0f} MB"


def test_analysis_rate_is_restricted_to_the_calibrated_rate():
    assert Settings(analysis_sample_rate=ANALYSIS_SR).analysis_sample_rate == 22050
    with pytest.raises(ValidationError):
        Settings(analysis_sample_rate=44100)
