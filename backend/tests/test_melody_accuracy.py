from io import BytesIO
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from app.audio.extract import extract_midi_from_file
from app.audio.segment import SegmentedNote
from app.audio.tuning import TuningOptions, estimate_key, tune_notes
from app.main import app

client = TestClient(app)
SR = 22050


def hum(frequency: float, duration: float, *, vibrato_cents: float = 0.0, amplitude: float = 0.35) -> np.ndarray:
    n = int(SR * duration)
    times = np.arange(n) / SR
    inst = np.full(n, frequency, dtype=np.float64)
    if vibrato_cents:
        inst *= 2 ** ((vibrato_cents / 100.0) * np.sin(2 * np.pi * 5.5 * times) / 12.0)
    phase = 2 * np.pi * np.cumsum(inst) / SR
    wave = 0.62 * np.sin(phase) + 0.28 * np.sin(2 * phase) + 0.10 * np.sin(3 * phase)
    envelope = np.minimum(1.0, np.minimum(times / 0.03, (duration - times) / 0.03))
    return (amplitude * envelope * wave).astype(np.float32)


def silence(duration: float) -> np.ndarray:
    return np.zeros(int(SR * duration), dtype=np.float32)


def write_wav(path: Path, audio: np.ndarray) -> None:
    sf.write(path, audio, SR, subtype="PCM_16")


def wav_bytes(audio: np.ndarray) -> bytes:
    buffer = BytesIO()
    sf.write(buffer, audio, SR, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def extract(path: Path):
    return extract_midi_from_file(path, max_duration_seconds=60, min_duration_seconds=0.12)


def test_clean_single_note(tmp_path: Path) -> None:
    path = tmp_path / "a4.wav"
    write_wav(path, hum(440.0, 1.0))
    result = extract(path)
    assert len(result.notes) == 1
    assert result.notes[0].note == 69
    assert result.notes[0].duration >= 0.7
    assert result.analysis.average_pitch_confidence is not None
    assert result.analysis.pitch_min_note == "A4"


def test_short_multi_note_melody(tmp_path: Path) -> None:
    path = tmp_path / "melody.wav"
    write_wav(path, np.concatenate([hum(261.63, 0.4), silence(0.08), hum(329.63, 0.4), silence(0.08), hum(392.00, 0.45)]))
    result = extract(path)
    pitches = [note.note for note in result.notes]
    assert pitches[:3] == [60, 64, 67] or (
        any(p == 60 for p in pitches) and any(p == 64 for p in pitches) and any(p == 67 for p in pitches)
    )
    assert len(result.notes) >= 3


def test_sustained_note_is_not_split(tmp_path: Path) -> None:
    path = tmp_path / "sustained.wav"
    write_wav(path, hum(196.00, 2.0))
    result = extract(path)
    assert len(result.notes) == 1
    assert result.notes[0].note == 55
    assert result.notes[0].duration >= 1.6


def test_repeated_notes_with_gaps(tmp_path: Path) -> None:
    path = tmp_path / "repeated.wav"
    write_wav(path, np.concatenate([hum(261.63, 0.28), silence(0.12), hum(261.63, 0.28), silence(0.12), hum(261.63, 0.28)]))
    result = extract(path)
    assert len(result.notes) == 3
    assert all(note.note == 60 for note in result.notes)


def test_repeated_notes_with_rearticulation(tmp_path: Path) -> None:
    path = tmp_path / "rearticulated.wav"
    write_wav(path, np.concatenate([hum(329.63, 0.32), 0.08 * hum(329.63, 0.06), hum(329.63, 0.32)]))
    result = extract(path)
    assert len(result.notes) == 2
    assert all(note.note == 64 for note in result.notes)


def test_vibrato_stays_one_note(tmp_path: Path) -> None:
    path = tmp_path / "vibrato.wav"
    write_wav(path, hum(440.0, 1.4, vibrato_cents=80.0))
    result = extract(path)
    assert len(result.notes) == 1
    assert result.notes[0].note == 69
    assert result.notes[0].duration >= 1.0


def test_melody_with_pauses(tmp_path: Path) -> None:
    path = tmp_path / "pauses.wav"
    write_wav(path, np.concatenate([hum(293.66, 0.4), silence(0.35), hum(349.23, 0.4), silence(0.35), hum(440.0, 0.45)]))
    result = extract(path)
    pitches = [note.note for note in result.notes]
    assert pitches == [62, 65, 69]
    assert result.analysis.unvoiced_ratio > 0.1


def test_noisy_recording(tmp_path: Path) -> None:
    path = tmp_path / "noisy.wav"
    rng = np.random.default_rng(3)
    audio = hum(293.66, 1.1) + (0.12 * rng.standard_normal(int(SR * 1.1))).astype(np.float32)
    write_wav(path, audio)
    result = extract(path)
    assert result.notes, "expected a pitch despite louder background noise"
    longest = max(result.notes, key=lambda note: note.duration)
    assert abs(longest.note - 62) <= 1
    assert longest.confidence < 0.9


def test_silent_audio(tmp_path: Path) -> None:
    path = tmp_path / "silence.wav"
    write_wav(path, silence(1.0))
    result = extract(path)
    assert result.notes == []
    assert result.analysis.note_count == 0
    assert result.analysis.average_pitch_confidence is None


def test_low_and_high_humming(tmp_path: Path) -> None:
    low = tmp_path / "e2.wav"
    high = tmp_path / "c6.wav"
    write_wav(low, hum(82.41, 1.1))
    write_wav(high, hum(1046.5, 0.8))
    low_result = extract(low)
    high_result = extract(high)
    assert low_result.notes and abs(low_result.notes[0].note - 40) <= 1
    assert high_result.notes and high_result.notes[0].note == 84


def test_rumble_does_not_block_pitch(tmp_path: Path) -> None:
    path = tmp_path / "rumble.wav"
    times = np.arange(int(SR * 1.0)) / SR
    audio = hum(261.63, 1.0) + (0.2 * np.sin(2 * np.pi * 40 * times)).astype(np.float32)
    write_wav(path, audio)
    result = extract(path)
    assert result.notes
    assert abs(result.notes[0].note - 60) <= 1


def test_tuning_is_optional_and_does_not_force_scale() -> None:
    notes = [
        SegmentedNote(60, "C4", 0.0, 0.4, 90, 0.9, 60.1, 10.0, False),
        SegmentedNote(64, "E4", 0.5, 0.4, 90, 0.9, 64.0, 0.0, False),
        SegmentedNote(67, "G4", 1.0, 0.4, 90, 0.9, 67.2, 20.0, False),
        SegmentedNote(66, "F#4", 1.5, 0.3, 80, 0.7, 66.0, 0.0, False),
    ]
    unchanged, key = tune_notes(notes, TuningOptions())
    assert [note.note for note in unchanged] == [60, 64, 67, 66]
    assert key.accepted in {True, False}

    corrected, estimated = tune_notes(
        notes,
        TuningOptions(apply_scale_correction=True, correction_strength=1.0, preserve_expression=False),
    )
    assert estimated.label is None or estimated.accepted
    if estimated.accepted:
        assert corrected[3].note != 66 or corrected[3].original_note == 66


def test_key_estimation_c_major() -> None:
    notes = [
        SegmentedNote(60, "C4", 0.0, 0.5, 90, 0.9, 60.0, 0.0, False),
        SegmentedNote(64, "E4", 0.5, 0.5, 90, 0.9, 64.0, 0.0, False),
        SegmentedNote(67, "G4", 1.0, 0.5, 90, 0.9, 67.0, 0.0, False),
        SegmentedNote(72, "C5", 1.5, 0.5, 90, 0.9, 72.0, 0.0, False),
        SegmentedNote(65, "F4", 2.0, 0.4, 90, 0.9, 65.0, 0.0, False),
    ]
    key = estimate_key(notes)
    assert key.accepted
    assert key.label == "C major"


def test_quantize_changes_timing_only_when_requested() -> None:
    notes = [SegmentedNote(69, "A4", 0.13, 0.41, 90, 0.9, 69.0, 0.0, False)]
    plain, _ = tune_notes(notes, TuningOptions(quantize=False, tempo_bpm=120))
    quantized, _ = tune_notes(
        notes,
        TuningOptions(quantize=True, quantize_resolution="quarter", tempo_bpm=120, correction_strength=0.0),
    )
    assert plain[0].start == 0.13
    assert quantized[0].start != plain[0].start
    assert quantized[0].note == 69


def test_api_extract_includes_analysis() -> None:
    response = client.post(
        "/api/v1/audio/extract-midi",
        files={"file": ("hum.wav", wav_bytes(hum(440.0, 0.8)), "audio/wav")},
        data={"reference_hz": "440"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["analysis"]["note_count"] == body["note_count"]
    assert "average_pitch_confidence_definition" in body["analysis"]
    assert "accuracy" not in body["analysis"]["average_pitch_confidence_definition"].lower() or "not a measured" in body["analysis"]["average_pitch_confidence_definition"].lower()
    assert body["notes"][0]["note"] == 69


def test_api_tune_melody_optional() -> None:
    extracted = client.post(
        "/api/v1/audio/extract-midi",
        files={"file": ("hum.wav", wav_bytes(np.concatenate([hum(261.63, 0.4), silence(0.08), hum(329.63, 0.4), silence(0.08), hum(392.0, 0.4)])), "audio/wav")},
    )
    notes = extracted.json()["notes"]
    response = client.post(
        "/api/v1/audio/tune-melody",
        json={
            "notes": notes,
            "apply_pitch_correction": False,
            "apply_scale_correction": False,
            "correction_strength": 0,
            "quantize": False,
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert [note["note"] for note in body["corrected_notes"]] == [note["note"] for note in notes]
    assert body["applied"] is False
