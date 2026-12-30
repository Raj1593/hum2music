from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from app.audio.extract import extract_midi_from_file
from app.audio.pitch import _correct_octave_jumps, midi_to_hz

SR = 22050
NOTE_FRAMES = 40  # about 0.46 s at the 11.6 ms analysis hop
GAP_FRAMES = 10


def contour(pitches, *, frames=NOTE_FRAMES, gap=0):
    parts = []
    for pitch in pitches:
        parts.append(np.full(frames, float(pitch)))
        parts.append(np.full(gap, np.nan))
    return np.concatenate(parts)


def correct(midi):
    return _correct_octave_jumps(midi, np.isfinite(midi))


def transcribe(tmp_path: Path, pitches) -> list[int]:
    t = np.arange(int(0.4 * SR)) / SR
    envelope = np.minimum(1.0, np.minimum(t / 0.03, (0.4 - t) / 0.03))
    gap = np.zeros(int(0.15 * SR))
    parts = [gap]
    for pitch in pitches:
        phase = 2 * np.pi * midi_to_hz(float(pitch)) * t
        wave = 0.62 * np.sin(phase) + 0.28 * np.sin(2 * phase) + 0.10 * np.sin(3 * phase)
        parts += [0.35 * envelope * wave, gap]
    path = tmp_path / "octave.wav"
    sf.write(path, np.concatenate(parts), SR, subtype="PCM_16")
    result = extract_midi_from_file(path, max_duration_seconds=60, min_duration_seconds=0.12)
    return [note.note for note in result.notes]


@pytest.mark.parametrize("gap", [0, GAP_FRAMES])
@pytest.mark.parametrize("low", [45.0, 55.0, 60.3, 72.0])
def test_upward_octave_transition_is_preserved(low, gap):
    midi = contour([low, low, low, low + 12], gap=gap)
    np.testing.assert_array_equal(correct(midi), midi)


@pytest.mark.parametrize("gap", [0, GAP_FRAMES])
@pytest.mark.parametrize("high", [57.0, 67.0, 72.3, 84.0])
def test_downward_octave_transition_is_preserved(high, gap):
    midi = contour([high, high, high, high - 12], gap=gap)
    np.testing.assert_array_equal(correct(midi), midi)


@pytest.mark.parametrize(
    "pitches",
    [
        [48, 60],
        [60, 48],
        [50, 62, 50, 62, 62, 50],
        [55, 67, 55, 55],
        [67, 67, 55],
        [55, 57, 55, 67],
        [60, 62, 64, 72],
        [48, 60, 72, 60, 48],
        [55.0, 55.0, 67.8],  # inside the range the removed global rule used to move
        [55.0, 55.0, 66.3],
    ],
)
def test_octave_patterns_survive_any_context(pitches):
    midi = contour(pitches, gap=GAP_FRAMES)
    np.testing.assert_array_equal(correct(midi), midi)


def test_short_upper_note_after_long_lower_note_is_preserved():
    midi = np.concatenate([np.full(200, 52.0), np.full(15, 64.0), np.full(200, 52.0)])
    np.testing.assert_array_equal(correct(midi), midi)


@pytest.mark.parametrize("pitches", [[55, 67, 55, 55], [67, 67, 55], [50, 62, 50]])
def test_octave_leaps_survive_full_extraction(tmp_path, pitches):
    assert transcribe(tmp_path, pitches) == pitches


@pytest.mark.parametrize("pitch", [36.0, 60.0, 69.4, 96.0])
def test_stable_note_is_unchanged(pitch):
    midi = np.full(100, pitch)
    np.testing.assert_array_equal(correct(midi), midi)


def test_ordinary_melody_and_vibrato_are_unchanged():
    vibrato = 0.5 * np.sin(2 * np.pi * 5.5 * np.arange(NOTE_FRAMES * 6) * 256 / SR)
    midi = contour([60, 64, 67, 65, 62, 60]) + vibrato
    np.testing.assert_array_equal(correct(midi), midi)


@pytest.mark.parametrize("offset", [12.0, -12.0, 12.5, -11.5, 24.0, -24.0])
@pytest.mark.parametrize("length", [1, 3, 5])
def test_short_octave_glitch_is_corrected(offset, length):
    midi = np.full(100, 60.0)
    midi[50 : 50 + length] += offset
    expected = np.full(100, 60.0)
    expected[50 : 50 + length] = 60.0 + offset - 12.0 * round(offset / 12.0)
    np.testing.assert_allclose(correct(midi), expected)


def test_glitch_inside_an_octave_leap_is_corrected_locally():
    expected = contour([55, 55, 55, 67])
    midi = expected.copy()
    midi[140:142] -= 12.0
    np.testing.assert_array_equal(correct(midi), expected)


def test_input_is_not_mutated():
    midi = np.full(50, 60.0)
    midi[25] = 72.0
    before = midi.copy()
    correct(midi)
    np.testing.assert_array_equal(midi, before)


def test_invalid_frames_stay_invalid():
    midi = np.full(60, 60.0)
    midi[:10] = np.nan
    midi[20] = np.inf
    midi[30] = 72.0
    result = correct(midi)
    assert np.isnan(result[:10]).all()
    assert np.isposinf(result[20])
    assert result[30] == 60.0


def test_empty_and_fully_unvoiced_contours():
    assert correct(np.array([], dtype=float)).size == 0
    midi = np.full(30, np.nan)
    np.testing.assert_array_equal(correct(midi), midi)


def test_too_few_voiced_frames_are_left_alone():
    midi = np.full(50, 60.0)
    midi[25] = 72.0
    voiced = np.zeros(50, dtype=bool)
    voiced[24:27] = True
    np.testing.assert_array_equal(_correct_octave_jumps(midi, voiced), midi)
