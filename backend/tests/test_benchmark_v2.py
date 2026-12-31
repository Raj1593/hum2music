import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from app.audio.extract import AudioValidationError, ExtractedNote, extract_midi_from_file
from app.audio.segment import segment_notes
from app.audio_validation import inspect_for_analysis
from benchmark import dataset as v1_data, evaluate as v1_eval, metrics as v1_metrics, synthetic as v1_synth
from benchmark.v2 import adapter, cases as C, evaluate as E, metrics as M, synth
from benchmark.v2.adapter import EstGlide, Estimate, EstNote
from benchmark.v2.schema import Glide, RefNote, Vibrato, load_dataset

CASES = {c.id: c for c in C.all_cases()}
SUBSET = ["octave_up_mid", "octave_down_mid", "quiet_contrast_12", "negative_white", "slide_between_mid",
          "expression_vib_4hz_40", "expression_crescendo", "timing_legato"]
NOW = frozenset({"midi_float", "velocity"})
ALL = NOW | {"slides", "vibrato", "contour"}


def R(p, a, b, **kw):
    return RefNote(float(p), a, b, **kw)


def N(p, a, b, **kw):
    kw.setdefault("midi_float", float(p))
    return EstNote(float(round(p)), a, b, **kw)


def score(ref, est, dur=10.0, caps=NOW):
    return M.clip_metrics(M.raw_stats(ref, Estimate(tuple(est), caps), dur))


def v(m, k):
    assert m[k]["status"] == "ok", (k, m[k])
    return m[k]["value"]


@pytest.fixture(scope="module")
def manifest(tmp_path_factory):
    return synth.generate(tmp_path_factory.mktemp("v2"), [CASES[i] for i in SUBSET])


@pytest.fixture(scope="module")
def data(manifest):
    return load_dataset(manifest, "synthetic")


def rec(data, rid):
    return next(r for r in data.recordings if r.id == rid)


# ---------- generation ----------

def test_suite_covers_every_planned_scenario():
    cases = C.all_cases()
    assert len(cases) == len(CASES) == 78
    subs = {(c.category, c.subcategory) for c in cases}
    for cat, names in {"octave": "up down alternating repeated short context", "quiet": "level contrast whole sparse snr",
                       "slide": "in out between chromatic", "expression": "vibrato drift dynamics",
                       "timing": "uneven mixed legato pauses repeated offgrid tempo", "long": "phrases sustain"}.items():
        assert {(cat, n) for n in names.split()} <= subs
    assert {c.length for c in cases if c.category == "long"} == {10.0, 30.0, 60.0}
    rates = [n["vibrato"]["rate_hz"] for c in cases for n in c.notes if "vibrato" in n]
    assert min(rates) == 4 and max(rates) == 8
    for c in cases:
        assert 0.12 <= c.length <= 60
        assert all(b["onset"] >= a["offset"] for a, b in zip(c.notes, c.notes[1:])), c.id
        assert c.category == "negative" or c.notes[-1]["offset"] <= c.length


def test_generator_is_independent_of_transcriber():
    for mod in (C, synth):
        src = Path(mod.__file__).read_text(encoding="utf-8")
        assert "from app" not in src and "import app" not in src and "adapter" not in src


def test_generation_is_deterministic(manifest, tmp_path):
    again = synth.generate(tmp_path, [CASES["slide_between_mid"]])  # alone, so order independence is covered
    first = {e["id"]: e for e in json.loads(manifest.read_text())["recordings"]}
    assert json.loads(again.read_text())["recordings"][0] == first["slide_between_mid"]
    assert len({c.seed for c in CASES.values()}) == len(CASES)


def _dominant_midi(x, sr):
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x)), 1 << 18))
    return 69 + 12 * np.log2(np.argmax(spec) * sr / (1 << 18) / 440)


def test_annotations_match_rendered_audio(data):
    for rid in ("octave_up_mid", "quiet_contrast_12"):
        r = rec(data, rid)
        x, sr = sf.read(r.path)
        for n in r.notes:
            seg = x[int(round(n.onset * sr)):int(round(n.offset * sr))]
            assert _dominant_midi(seg, sr) == pytest.approx(n.pitch, abs=0.05)
            assert 10 * np.log10(np.mean(seg ** 2)) == pytest.approx(n.level_dbfs, abs=0.1)
        gap = x[int((r.notes[0].offset + 0.01) * sr):int((r.notes[1].onset - 0.01) * sr)]
        assert np.sqrt(np.mean(gap ** 2)) < 0.001


def test_reference_curves_follow_annotations(data):
    r = rec(data, "slide_between_mid")
    a, b = r.notes[:2]
    at = lambda t: r.curves.midi[int(round(t / 0.01))]
    assert a.offset == b.onset and b.legato
    assert at(a.offset) == pytest.approx((a.pitch + b.pitch) / 2, abs=0.1)
    assert at(a.onset + 0.3) == pytest.approx(a.pitch)
    assert np.isnan(at(0.1))

    r = rec(data, "expression_vib_4hz_40")
    n = r.notes[0]
    seg = r.curves.midi[int(n.onset * 100) + 5:int(n.offset * 100) - 5]
    assert (seg.max() - n.pitch) * 100 == pytest.approx(40, abs=2)
    spectrum = np.abs(np.fft.rfft(seg - n.pitch, 10000))
    assert np.argmax(spectrum) / 100 == pytest.approx(4, abs=0.2)

    r = rec(data, "expression_crescendo")
    x, sr = sf.read(r.path)
    n = r.notes[0]
    rms = lambda t: 20 * np.log10(np.sqrt(np.mean(x[int(t * sr):int((t + 0.2) * sr)] ** 2)))
    assert rms(n.offset - 0.3) - rms(n.onset + 0.1) == pytest.approx(18, abs=1)


# ---------- validation ----------

def _edit(manifest, tmp_path, change):
    import shutil
    shutil.copytree(manifest.parent, tmp_path / "d")
    path = tmp_path / "d" / "manifest.json"
    doc = json.loads(path.read_text())
    change(doc, tmp_path / "d")
    path.write_text(json.dumps(doc))
    return path


@pytest.mark.parametrize("change", [
    {"sha256": "0"}, {"frames": 5}, {"sample_rate": 8000}, {"category": "x"}, {"negative": True},
    {"notes": []}, {"file": "../a.wav"}, {"curves": None}, {"metadata": {}},
    {"notes": [{"pitch": 60, "onset": 1, "offset": 0.5}]},
    {"notes": [{"pitch": 60, "onset": 0, "offset": 1, "glide_in": {"pitch": 58, "seconds": 2}}]},
    {"notes": [{"pitch": 60, "onset": 0, "offset": 1, "glide_out": {"pitch": 61, "seconds": 0.1, "between": True}}]},
])
def test_invalid_entries_are_rejected(manifest, tmp_path, change):
    with pytest.raises(v1_data.DatasetError):
        load_dataset(_edit(manifest, tmp_path, lambda d, _: d["recordings"][0].update(change)), "synthetic")


def test_tampered_curves_are_rejected(manifest, tmp_path):
    path = _edit(manifest, tmp_path, lambda d, root: (root / d["recordings"][0]["curves"]["file"]).write_text("{}"))
    with pytest.raises(v1_data.DatasetError, match="sha256"):
        load_dataset(path, "synthetic")


def _as_real(granted=True):
    def change(d, _):
        d["kind"] = "real"
        d["recordings"] = d["recordings"][:1]
        e = d["recordings"][0]
        e.pop("curves")
        e["metadata"] = {"performer_id": "p", "device": "d", "environment": "e", "annotator": "a"}
        e["consent"] = {"granted": granted, "date": "2026-12-30", "owner": "p", "license": "test", "record_ref": "c1"}
    return change


def test_real_and_synthetic_stay_separate(manifest, tmp_path):
    with pytest.raises(v1_data.DatasetError, match="expected a real"):
        load_dataset(manifest, "real")
    with pytest.raises(v1_data.DatasetError, match="consent"):
        load_dataset(_edit(manifest, tmp_path / "a", _as_real(False)), "real")
    real = E.evaluate(load_dataset(_edit(manifest, tmp_path / "b", _as_real()), "real"), transcribe=lambda p: Estimate((), NOW))
    assert real["kind"] == "real"
    with pytest.raises(v1_data.DatasetError, match="cannot compare"):
        E.compare({**real, "kind": "synthetic"}, real)


# ---------- pitch error ----------

@pytest.mark.parametrize("cents", [80, -80, 1200, -2400])
def test_pitch_error_includes_wrong_pitches(cents):
    m = score([R(60, 1, 2)], [N(60 + cents / 100, 1, 2)])
    assert v(m, "pitch_pairs") == 1
    assert v(m, "pitch_error_mean_signed_cents") == pytest.approx(cents)
    assert v(m, "pitch_error_median_abs_cents") == pytest.approx(abs(cents))
    assert v(m, "octave_error_rate") == (1.0 if abs(cents) >= 1200 else 0.0)


def test_signed_errors_cancel_only_in_the_mean():
    m = score([R(60, 1, 2), R(62, 3, 4)], [N(60.3, 1, 2), N(61.7, 3, 4)])
    assert v(m, "pitch_error_median_abs_cents") == pytest.approx(30)
    assert v(m, "pitch_error_mean_signed_cents") == pytest.approx(0)


def test_one_octave_error_among_correct_notes():
    ref = [R(60, i, i + 0.5) for i in range(4)]
    m = score(ref, [N(72 if i == 0 else 60, i, i + 0.5) for i in range(4)])
    assert v(m, "octave_error_rate") == 0.25
    assert v(m, "pitch_error_mean_signed_cents") == pytest.approx(300)
    assert v(m, "pitch_error_median_abs_cents") == 0


def test_onset_tolerance_and_unmatched_counts():
    ref = [R(60, 1, 2), R(62, 3, 4)]
    m = score(ref, [N(60, 1.09, 2), N(62, 3.11, 4), N(64, 6, 7)])
    assert (v(m, "pitch_pairs"), v(m, "unmatched_reference_notes"), v(m, "unmatched_estimated_notes")) == (1, 1, 2)


@pytest.mark.parametrize("ref,est,counts", [([R(60, 1, 2)], [], (1, 0)), ([], [N(60, 1, 2)], (0, 1)), ([], [], (0, 0))])
def test_no_pairs_gives_undefined_error(ref, est, counts):
    m = score(ref, est)
    assert m["pitch_error_median_abs_cents"]["status"] == m["octave_error_rate"]["status"] == "undefined"
    assert (v(m, "unmatched_reference_notes"), v(m, "unmatched_estimated_notes")) == counts


# ---------- adapter ----------

def test_adapter_validates_midi_float():
    good = ExtractedNote(60, "C4", 0.0, 1.0, 90, 0.9, 60.2, 20.0)
    default = ExtractedNote(60, "C4", 1.0, 1.0, 90, 0.9)
    bad = ExtractedNote(60, "C4", 2.0, 1.0, 90, 0.9, 60.2, -20.0)
    est = adapter.adapt(SimpleNamespace(notes=[good, default, bad]), ExtractedNote)
    assert est.supports == ALL
    assert [n.midi_float for n in est.notes] == [60.2, None, None]
    assert adapter.valid_midi_float(60, None, 0) is None and adapter.valid_midi_float(60, float("nan"), 0) is None
    m = M.clip_metrics(M.raw_stats([R(60, 0, 1), R(60, 1, 2)], est, 4.0))
    assert v(m, "pitch_pairs_without_float") == 1 and v(m, "pitch_error_mean_signed_cents") == pytest.approx(20)
    assert m["pitch_accuracy_25c"]["status"] == "undefined"


def test_missing_outputs_are_not_supported():
    @dataclass
    class Bare:
        note: int
        start: float
        duration: float

    est = adapter.adapt(SimpleNamespace(notes=[Bare(60, 0.0, 1.0)]), Bare)
    m = M.clip_metrics(M.raw_stats([R(60, 0, 1)], est, 2.0))
    for k in M.REQUIRES:
        assert m[k]["status"] == "not_supported" and m[k]["value"] is None
    agg = M.aggregate([M.raw_stats([R(60, 0, 1)], est, 2.0)])
    assert agg["slide_f1"]["status"] == "not_supported"


# ---------- other metrics ----------

def test_counts_false_notes_and_timing():
    ref = [R(60, 1, 2), R(62, 3, 4)]
    m = score(ref, [N(60, 1.02, 2.06), N(62, 2.96, 4.0), N(70, 6, 7)], dur=30.0)
    assert v(m, "false_notes_per_minute") == 2.0 and v(m, "unmatched_notes_per_minute") == 2.0
    assert v(m, "notes_per_reference") == 1.5
    assert v(m, "onset_error_mean_ms") == pytest.approx(-10) and v(m, "onset_error_p90_abs_ms") == pytest.approx(38)
    assert v(m, "offset_error_median_ms") == pytest.approx(30)


def test_frame_metrics():
    m = score([R(60, 0, 1)], [N(60.3, 0, 1.5)], dur=2.0)
    assert v(m, "pitch_accuracy_25c") == 0 and v(m, "voicing_false_alarm") == pytest.approx(0.5)
    assert v(score([R(60, 0, 1)], [N(60.2, 0, 1)], dur=2.0), "pitch_accuracy_25c") == 1


def test_recall_by_level_and_dynamics():
    ref = [R(60, i, i + 0.5, level_dbfs=lv) for i, lv in enumerate((-15, -25, -35, -45))]
    est = [N(60, i, i + 0.5, velocity=100 - 10 * i) for i in range(3)]
    s = M.raw_stats(ref, Estimate(tuple(est), NOW), 5.0)
    assert v(M.clip_metrics(s), "dynamics_spearman") == pytest.approx(1)
    lv = M.recall_by_level([s])
    assert lv["absolute_dbfs"]["-50..-40"]["value"] == 0 and lv["absolute_dbfs"]["-20..0"]["value"] == 1
    assert lv["relative_db"]["<-24"]["value"] == 0 and lv["relative_db"]["0..-6"]["notes"] == 1
    assert lv["absolute_dbfs"]["-inf..-50"]["status"] == "undefined"


def test_timing_drift():
    ref = [R(60, i * 2.0, i * 2.0 + 1) for i in range(10)]
    est = [N(60, n.onset + n.onset * 0.001, n.offset) for n in ref]
    assert v(score(ref, est, 20.0), "timing_drift_ms_per_minute") == pytest.approx(60)


def test_expression_metrics_with_supported_output():
    ref = [R(60, 0, 1, glide_in=Glide(57, 0.2), glide_out=Glide(62, 0.1, True)),
           R(64, 1, 2, glide_in=Glide(62, 0.1, True)),
           R(65, 3, 4, vibrato=Vibrato(5, 50))]
    est = [N(60, 0, 1, slides=(EstGlide("in", 1), EstGlide("between", -1))), N(64, 1, 2),
           N(65, 3, 4, vibrato=Vibrato(5.5, 40))]
    m = score(ref, est, 5.0, ALL)
    assert v(m, "slide_precision") == v(m, "slide_recall") == v(m, "slide_f1") == 0.5
    assert v(m, "vibrato_rate_error_hz") == 0.5 and v(m, "vibrato_depth_rel_error") == pytest.approx(0.2)
    assert v(m, "vibrato_precision") == v(m, "vibrato_recall") == v(m, "vibrato_f1") == 1.0
    missed = score([R(65, 3, 4, vibrato=Vibrato(5, 50)), R(67, 5, 6)],
                   [N(65, 3, 4), N(67, 5, 6, vibrato=Vibrato(5, 40))], 7.0, ALL)
    assert v(missed, "vibrato_precision") == 0.0 and v(missed, "vibrato_recall") == 0.0 and v(missed, "vibrato_f1") == 0.0
    m = score([R(60, 0, 1)], [N(60, 0, 1, contour=(0.01, np.full(100, 60.1)))], 2.0, ALL)
    assert v(m, "contour_error_median_abs_cents") == pytest.approx(10)


def test_negative_clips_stay_out_of_f1():
    assert M.legacy([], [], 5.0) is None
    good = M.raw_stats([R(60, 0, 1)], Estimate((N(60, 0, 1),), NOW), 30.0)
    neg = M.raw_stats([], Estimate((N(60, 0, 1),), NOW), 30.0)
    agg = M.aggregate([good, neg])
    assert v(agg, "false_notes_per_minute") == 1.0 and v(agg, "notes_per_reference") == 1.0
    assert agg["pitch_accuracy_25c"]["clips"] == 1


# ---------- 60 s boundary ----------

def _boundary_case(rate, **kw):
    onsets = [0.5, *[3.0 + 3.0 * i for i in range(18)], 58.8]
    onsets[10] = 30.0
    notes = [C.note((57, 60, 64)[i % 3], t, 1.0) for i, t in enumerate(onsets)]
    return C.Case(f"boundary_{rate}", "long", "boundary", notes, rate=rate, timbre="hum", duration=60.0, **kw)


@pytest.mark.parametrize("rate", [22050, 48000])
def test_exact_60s_boundary_and_alignment(tmp_path, rate):
    path = synth.generate(tmp_path / "d", [_boundary_case(rate, noise="none", noise_dbfs=None, fade=0.0005)])
    r = load_dataset(path, "synthetic").recordings[0]
    assert r.frames == 60 * rate and len(r.curves.midi) == 6000
    x, _ = sf.read(r.path)
    assert inspect_for_analysis(r.path.read_bytes(), max_duration_seconds=60).duration == 60.0

    # audio against annotations: locate each note's edges from the samples alone
    loud = np.flatnonzero(np.abs(x) > 1e-4)
    breaks = np.flatnonzero(np.diff(loud) > rate // 10)
    starts, ends = loud[np.r_[0, breaks + 1]] / rate, (loud[np.r_[breaks, -1]] + 1) / rate
    assert len(starts) == len(r.notes)
    for n, a, b in zip(r.notes, starts, ends):
        assert abs(a - n.onset) <= 0.002 and abs(b - n.offset) <= 0.002
        assert r.curves.midi[int(round((n.onset + 0.5) * 100))] == n.pitch

    result = extract_midi_from_file(r.path, **E.TRANSCRIBE)
    assert result.duration == 60.0
    assert [n.note for n in result.notes] == [n.pitch for n in r.notes]
    on = [e.start - n.onset for e, n in zip(result.notes, r.notes)]
    off = [e.start + e.duration - n.offset for e, n in zip(result.notes, r.notes)]
    assert max(map(abs, on)) <= 0.05 and max(map(abs, off)) <= 0.10
    assert abs(on[-1] - on[0]) <= 0.025

    over = np.concatenate([x, [0.0]])
    sf.write(r.path, over, rate, subtype="PCM_16")
    doc = json.loads(path.read_text())
    doc["recordings"][0].update(frames=len(over), sha256=v1_data.sha256_file(r.path))
    path.write_text(json.dumps(doc))
    with pytest.raises(v1_data.DatasetError, match="60 seconds"):
        load_dataset(path, "synthetic")
    with pytest.raises(AudioValidationError):
        inspect_for_analysis(r.path.read_bytes(), max_duration_seconds=60)
    with pytest.raises(AudioValidationError):
        extract_midi_from_file(r.path, **E.TRANSCRIBE)


def test_long_suite_case_fills_its_duration():
    c = CASES["long_60s"]
    assert c.notes[-1]["offset"] > 55 and len(c.notes) > 50


# ---------- runner ----------

def test_tracking_reproduces_transcriber_notes(data):
    r = rec(data, "quiet_contrast_12")
    tr = adapter.track(r.path, E.TRANSCRIBE)
    assert [(n.note, n.start) for n in segment_notes(tr)] == [(n.note, n.start) for n in extract_midi_from_file(r.path, **E.TRANSCRIBE).notes]


def test_run_is_reproducible_and_never_overwrites(tmp_path, capsys):
    only = ["octave_two_note", "negative_silence"]
    a = E.run(tmp_path / "a", only=only, tracking=True)
    b = E.run(tmp_path / "b", only=only, tracking=True)
    assert (tmp_path / "a" / "results.json").read_bytes() == (tmp_path / "b" / "results.json").read_bytes()
    assert a["real"]["status"] == "pending" and "not evidence" in a["synthetic"]["scope"]
    assert a["synthetic"]["by_category"]["negative"]["legacy"] is None
    assert all(x == y for _, x, y in E.compare(a["synthetic"], b["synthetic"]))
    with pytest.raises(v1_data.DatasetError, match="not empty"):
        E.run(tmp_path / "a", only=only)
    with pytest.raises(v1_data.DatasetError, match="overwrite"):
        E.write_new(tmp_path / "a" / "results.json", {})
    with pytest.raises(v1_data.DatasetError):
        E.run(tmp_path / "c", save_baseline=tmp_path / "a" / "results.json")
    assert E.main(["compare", str(tmp_path / "a" / "results.json"), str(tmp_path / "b" / "results.json")]) == 0
    assert "Synthetic audio only" in capsys.readouterr().out


# ---------- v1 compatibility and P1.2 ----------

def _sha(name):
    return hashlib.sha256((v1_eval.ROOT / name).read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def test_protected_baselines_are_unchanged():
    assert _sha("baseline-results.json") == "e73b94b1b03b62b1787c596e9e0adbe1ba6f5ea5691e2f40a84cb8cca782826e"
    assert _sha("p1.2-v1-results.json") == "be25bede0aaa58f0b98131d70a420ba89530f8551eef8c9a3e6cae81eeae62d5"


def test_legacy_block_equals_v1_score():
    ref, est = [R(60, 0.5, 1.0, glide_in=Glide(58, 0.2))], [N(60, 0.53, 1.0)]
    expected = v1_metrics.score([v1_data.Note(60, 0.5, 1.0, None, 58, 0.2)], [v1_data.Note(60, 0.53, 1.0)], 2.0)
    assert M.legacy(ref, est, 2.0) == {k: round(x, 4) for k, x in expected.items()}


def test_v1_keeps_p12_scores(tmp_path):
    base = json.loads((v1_eval.ROOT / "p1.2-v1-results.json").read_text())["synthetic"]
    now = v1_eval.evaluate(v1_data.load_dataset(v1_synth.generate(tmp_path), "synthetic"))
    assert now["dataset"] == "synthetic-v1" and now["recordings"] == 24
    assert now["by_category"]["octave_change"]["note_f1"] >= 0.80
    for cat, old in base["by_category"].items():
        assert now["by_category"][cat]["note_f1"] >= old["note_f1"] - 0.02, cat
