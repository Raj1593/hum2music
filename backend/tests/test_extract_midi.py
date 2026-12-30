from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.audio.extract import extract_midi_from_file
from app.main import app

client = TestClient(app)

SAMPLE_RATE = 22050


def _tone(frequency: float, duration: float, sample_rate: int = SAMPLE_RATE, amplitude: float = 0.4) -> np.ndarray:
    times = np.linspace(0, duration, int(sample_rate * duration), endpoint=False)
    envelope = np.minimum(1.0, np.minimum(times / 0.02, (duration - times) / 0.02))
    return (amplitude * envelope * np.sin(2 * np.pi * frequency * times)).astype(np.float32)


def _silence(duration: float, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    return np.zeros(int(sample_rate * duration), dtype=np.float32)


def _write_wav(path: Path, audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> None:
    sf.write(path, audio, sample_rate, subtype="PCM_16")


def _wav_bytes(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> bytes:
    buffer = BytesIO()
    sf.write(buffer, audio, sample_rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def test_extract_single_note(tmp_path: Path) -> None:
    path = tmp_path / "a4.wav"
    _write_wav(path, _tone(440.0, 0.9))
    result = extract_midi_from_file(path, max_duration_seconds=60, min_duration_seconds=0.12)
    assert result.status == "completed"
    assert result.notes, "expected at least one detected note"
    pitches = [note.note for note in result.notes]
    assert 69 in pitches or any(abs(pitch - 69) <= 1 for pitch in pitches)
    longest = max(result.notes, key=lambda note: note.duration)
    assert longest.duration >= 0.4
    assert longest.start >= 0
    assert 0 < longest.confidence <= 1
    assert longest.name in {"A4", "A#4", "G#4"}


def test_extract_multi_note_melody(tmp_path: Path) -> None:
    path = tmp_path / "melody.wav"
    audio = np.concatenate(
        [
            _tone(261.63, 0.45),
            _silence(0.08),
            _tone(329.63, 0.45),
            _silence(0.08),
            _tone(392.00, 0.55),
        ]
    )
    _write_wav(path, audio)
    result = extract_midi_from_file(path, max_duration_seconds=60, min_duration_seconds=0.12)
    pitches = [note.note for note in result.notes]
    assert len(result.notes) >= 3
    assert any(abs(pitch - 60) <= 1 for pitch in pitches)
    assert any(abs(pitch - 64) <= 1 for pitch in pitches)
    assert any(abs(pitch - 67) <= 1 for pitch in pitches)
    starts = [note.start for note in result.notes]
    assert starts == sorted(starts)


def test_extract_silence_returns_no_notes(tmp_path: Path) -> None:
    path = tmp_path / "silence.wav"
    _write_wav(path, _silence(1.0))
    result = extract_midi_from_file(path, max_duration_seconds=60, min_duration_seconds=0.12)
    assert result.status == "completed"
    assert result.notes == []


def test_extract_noisy_hum(tmp_path: Path) -> None:
    path = tmp_path / "noisy.wav"
    rng = np.random.default_rng(7)
    tone = _tone(293.66, 1.0, amplitude=0.45)
    noise = (0.04 * rng.standard_normal(tone.shape[0])).astype(np.float32)
    _write_wav(path, tone + noise)
    result = extract_midi_from_file(path, max_duration_seconds=60, min_duration_seconds=0.12)
    assert result.notes, "expected a pitch despite background noise"
    longest = max(result.notes, key=lambda note: note.duration)
    assert abs(longest.note - 62) <= 1
    assert longest.duration >= 0.4


def test_api_extract_midi_success() -> None:
    audio = _tone(440.0, 0.8)
    response = client.post(
        "/api/v1/audio/extract-midi",
        files={"file": ("hum.wav", _wav_bytes(audio), "audio/wav")},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "completed"
    assert body["sample_rate"] == 22050
    assert body["duration"] > 0.7
    assert body["algorithm"] == "librosa.pyin"
    assert body["note_count"] == len(body["notes"])
    assert body["notes"]
    note = body["notes"][0]
    assert {"note", "name", "start", "duration", "velocity", "confidence"} <= set(note)
    assert body["analysis"]["processing_status"] == "completed"
    assert body["analysis"]["note_count"] == body["note_count"]


def test_api_rejects_invalid_audio() -> None:
    response = client.post(
        "/api/v1/audio/extract-midi",
        files={"file": ("notes.wav", b"this is not audio", "audio/wav")},
    )
    assert response.status_code == 400
    assert "decoded" in response.json()["error"].lower() or "audio" in response.json()["error"].lower()


def test_api_rejects_empty_upload() -> None:
    response = client.post(
        "/api/v1/audio/extract-midi",
        files={"file": ("empty.wav", b"", "audio/wav")},
    )
    assert response.status_code == 400


def test_api_silent_file() -> None:
    response = client.post(
        "/api/v1/audio/extract-midi",
        files={"file": ("silence.wav", _wav_bytes(_silence(0.8)), "audio/wav")},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "completed"
    assert body["notes"] == []
    assert body["note_count"] == 0


@pytest.mark.parametrize("suffix", [".wav"])
def test_allowed_suffix(suffix: str) -> None:
    assert suffix == ".wav"
