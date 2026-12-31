"""P1.5 expressive pitch. Synthetic audio only; not a measure of real humming."""

import numpy as np
import soundfile as sf

from app.audio.extract import extract_midi_from_file
from benchmark import synthetic as v1_synth
from benchmark.p15 import cases as C, synth
from benchmark.v2 import cases as v2_cases, synth as v2_synth
from benchmark.v2.evaluate import TRANSCRIBE


def transcribe(path):
    return extract_midi_from_file(path, **TRANSCRIBE)


def render_case(tmp_path, case_id):
    case = next(c for c in C.all_cases() if c.id == case_id)
    synth.generate(tmp_path, [case])
    return tmp_path / "audio" / f"{case_id}.wav", case


def test_long_slide_stays_one_note_per_target(tmp_path):
    path, case = render_case(tmp_path, "p15_slide_in_long")
    result = transcribe(path)
    assert len(result.notes) == len(case.notes)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in case.notes]
    assert all(any(s.position == "in" for s in n.slides) for n in result.notes)


def test_vibrato_stays_one_note_and_is_labelled(tmp_path):
    path, case = render_case(tmp_path, "p15_vib_wide")
    result = transcribe(path)
    assert len(result.notes) == len(case.notes)
    assert all(n.vibrato is not None for n in result.notes)
    assert all(abs(n.vibrato.rate_hz - 6.0) <= 0.7 for n in result.notes)


def test_bend_return_stays_one_note(tmp_path):
    path, case = render_case(tmp_path, "p15_bend_rise_return")
    result = transcribe(path)
    assert len(result.notes) == len(case.notes)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in case.notes]


def test_stepwise_legato_is_not_merged(tmp_path):
    path, case = render_case(tmp_path, "p15_step_legato")
    result = transcribe(path)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in case.notes]


def test_steady_notes_have_no_slide_or_vibrato(tmp_path):
    path, _ = render_case(tmp_path, "p15_steady")
    result = transcribe(path)
    assert result.notes
    assert all(not n.slides and n.vibrato is None for n in result.notes)


def test_bend_is_not_labelled_as_vibrato(tmp_path):
    path, _ = render_case(tmp_path, "p15_bend_rise_return")
    result = transcribe(path)
    assert result.notes
    assert all(n.vibrato is None for n in result.notes)


def test_stepwise_scale_is_not_labelled_as_slide(tmp_path):
    path, case = render_case(tmp_path, "p15_step_scale")
    result = transcribe(path)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in case.notes]
    assert all(not n.slides for n in result.notes)


def _v1_clip(tmp_path, rid):
    for index, (case_id, _, rate, notes, options) in enumerate(v1_synth._cases()):
        if case_id == rid:
            path = tmp_path / f"{rid}.wav"
            audio = v1_synth._render(notes, rate, np.random.default_rng([v1_synth.SEED, index]), **options)
            sf.write(str(path), audio, rate, subtype="PCM_16")
            return path, notes
    raise AssertionError(f"{rid} is missing from the v1 suite")


def test_v1_slide_fragments_stay_with_their_notes(tmp_path):
    path, notes = _v1_clip(tmp_path, "slide_2")
    result = transcribe(path)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in notes]


def test_wide_vibrato_peaks_are_not_separate_notes(tmp_path):
    path, notes = _v1_clip(tmp_path, "vibrato_4")
    result = transcribe(path)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in notes]


def test_slow_downward_tail_stays_with_its_note(tmp_path):
    case = next(c for c in v2_cases.all_cases() if c.id == "slide_out_down_slow")
    audio, notes, _ = v2_synth.render(case)
    path = tmp_path / "slide_out_down_slow.wav"
    sf.write(str(path), audio, case.rate, subtype="PCM_16")
    result = transcribe(path)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in notes]


def test_drift_is_not_labelled_as_vibrato(tmp_path):
    case = next(c for c in v2_cases.all_cases() if c.id == "expression_drift_heavy")
    audio, notes, _ = v2_synth.render(case)
    path = tmp_path / "expression_drift_heavy.wav"
    sf.write(str(path), audio, case.rate, subtype="PCM_16")
    result = transcribe(path)
    assert [n.note for n in result.notes] == [int(n["pitch"]) for n in notes]
    assert all(n.vibrato is None for n in result.notes)
