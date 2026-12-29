from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

logger = logging.getLogger(__name__)

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
ANALYSIS_SR = 22050
HOP_LENGTH = 256
FRAME_LENGTH = 2048
FMIN_HZ = float(librosa.note_to_hz("C2"))
FMAX_HZ = float(librosa.note_to_hz("C6"))
MIN_MIDI = 36
MAX_MIDI = 84
VOICED_PROB_MIN = 0.28
NOTE_CONFIDENCE_MIN = 0.32
MIN_NOTE_SECONDS = 0.08
MERGE_GAP_SECONDS = 0.06
SILENCE_RMS = 0.012
MEDIAN_WIDTH = 5


class AudioDecodeError(ValueError):
    """Raised when an upload cannot be decoded as audio."""


class AudioValidationError(ValueError):
    """Raised when decoded audio fails duration or content checks."""


@dataclass(frozen=True)
class ExtractedNote:
    note: int
    name: str
    start: float
    duration: float
    velocity: int
    confidence: float


@dataclass(frozen=True)
class ExtractionResult:
    status: str
    sample_rate: int
    original_sample_rate: int
    duration: float
    algorithm: str
    notes: list[ExtractedNote]


def midi_note_name(note: int) -> str:
    octave = (note // 12) - 1
    return f"{NOTE_NAMES[note % 12]}{octave}"


def extract_midi_from_file(
    path: str | Path,
    *,
    max_duration_seconds: float,
    min_duration_seconds: float,
    analysis_sample_rate: int = ANALYSIS_SR,
) -> ExtractionResult:
    audio, original_sr = _load_mono(path)
    duration = float(len(audio) / original_sr) if original_sr else 0.0
    if duration < min_duration_seconds:
        raise AudioValidationError(
            f"Audio is too short ({duration:.2f}s). Record at least {min_duration_seconds:.2f}s."
        )
    if duration > max_duration_seconds:
        raise AudioValidationError(
            f"Audio is too long ({duration:.2f}s). Maximum duration is {max_duration_seconds:.0f}s."
        )

    if original_sr != analysis_sample_rate:
        audio = librosa.resample(audio, orig_sr=original_sr, target_sr=analysis_sample_rate)
    sample_rate = analysis_sample_rate

    audio = _normalize_peak(audio)
    if _is_silent(audio):
        return ExtractionResult(
            status="completed",
            sample_rate=sample_rate,
            original_sample_rate=int(original_sr),
            duration=round(duration, 4),
            algorithm="librosa.pyin",
            notes=[],
        )

    notes = _detect_notes(audio, sample_rate)
    return ExtractionResult(
        status="completed",
        sample_rate=sample_rate,
        original_sample_rate=int(original_sr),
        duration=round(duration, 4),
        algorithm="librosa.pyin",
        notes=notes,
    )


def _load_mono(path: str | Path) -> tuple[np.ndarray, int]:
    file_path = Path(path)
    try:
        audio, sample_rate = sf.read(str(file_path), always_2d=True, dtype="float32")
        mono = np.mean(audio, axis=1)
        return mono.astype(np.float32), int(sample_rate)
    except Exception:
        logger.info("soundfile_decode_failed", extra={"path": file_path.name})

    try:
        mono, sample_rate = librosa.load(str(file_path), sr=None, mono=True)
        return np.asarray(mono, dtype=np.float32), int(sample_rate)
    except Exception as exc:  # noqa: BLE001
        raise AudioDecodeError("The uploaded file could not be decoded as audio.") from exc


def _normalize_peak(audio: np.ndarray) -> np.ndarray:
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak <= 1e-9:
        return audio
    return (audio / peak * 0.89).astype(np.float32)


def _is_silent(audio: np.ndarray) -> bool:
    if audio.size == 0:
        return True
    rms = float(np.sqrt(np.mean(np.square(audio))))
    return rms < SILENCE_RMS


def _detect_notes(audio: np.ndarray, sample_rate: int) -> list[ExtractedNote]:
    f0, voiced_flag, voiced_probs = librosa.pyin(
        audio,
        fmin=FMIN_HZ,
        fmax=FMAX_HZ,
        sr=sample_rate,
        frame_length=FRAME_LENGTH,
        hop_length=HOP_LENGTH,
    )
    times = librosa.times_like(f0, sr=sample_rate, hop_length=HOP_LENGTH)
    hop_seconds = HOP_LENGTH / sample_rate
    rms = librosa.feature.rms(y=audio, frame_length=FRAME_LENGTH, hop_length=HOP_LENGTH)[0]
    if rms.shape[0] != f0.shape[0]:
        rms = np.resize(rms, f0.shape[0])

    midi = np.full(f0.shape, np.nan, dtype=np.float64)
    valid = np.isfinite(f0) & (f0 > 0)
    midi[valid] = librosa.hz_to_midi(f0[valid])
    midi = _median_filter_midi(midi, voiced_flag)

    frames: list[tuple[int, float, float, float]] = []
    for index, time in enumerate(times):
        confidence = float(voiced_probs[index]) if np.isfinite(voiced_probs[index]) else 0.0
        pitch = midi[index]
        is_voiced = bool(voiced_flag[index]) and confidence >= VOICED_PROB_MIN and np.isfinite(pitch)
        if not is_voiced:
            frames.append((-1, float(time), 0.0, float(rms[index])))
            continue
        note = int(np.clip(np.rint(pitch), MIN_MIDI, MAX_MIDI))
        frames.append((note, float(time), confidence, float(rms[index])))

    raw_notes = _group_frames(frames, hop_seconds)
    merged = _merge_nearby(raw_notes)
    filtered = [note for note in merged if note.duration >= MIN_NOTE_SECONDS and note.confidence >= NOTE_CONFIDENCE_MIN]
    return filtered


def _median_filter_midi(midi: np.ndarray, voiced_flag: np.ndarray) -> np.ndarray:
    filtered = midi.copy()
    half = MEDIAN_WIDTH // 2
    for index in range(len(midi)):
        if not voiced_flag[index] or not np.isfinite(midi[index]):
            continue
        window = midi[max(0, index - half) : index + half + 1]
        voiced_window = window[np.isfinite(window)]
        if voiced_window.size:
            filtered[index] = float(np.median(voiced_window))
    return filtered


def _group_frames(
    frames: list[tuple[int, float, float, float]],
    hop_seconds: float,
) -> list[ExtractedNote]:
    notes: list[ExtractedNote] = []
    current_pitch = -1
    start = 0.0
    end = 0.0
    confidences: list[float] = []
    energies: list[float] = []

    def flush() -> None:
        nonlocal current_pitch, confidences, energies
        if current_pitch < 0 or not confidences:
            current_pitch = -1
            confidences = []
            energies = []
            return
        duration = max(hop_seconds, end - start)
        notes.append(
            ExtractedNote(
                note=current_pitch,
                name=midi_note_name(current_pitch),
                start=round(start, 4),
                duration=round(duration, 4),
                velocity=_velocity_from_rms(energies),
                confidence=round(float(np.mean(confidences)), 4),
            )
        )
        current_pitch = -1
        confidences = []
        energies = []

    for pitch, time, confidence, energy in frames:
        if pitch < 0:
            flush()
            continue
        if current_pitch < 0:
            current_pitch = pitch
            start = time
            end = time + hop_seconds
            confidences = [confidence]
            energies = [energy]
            continue
        if pitch == current_pitch:
            end = time + hop_seconds
            confidences.append(confidence)
            energies.append(energy)
            continue
        flush()
        current_pitch = pitch
        start = time
        end = time + hop_seconds
        confidences = [confidence]
        energies = [energy]

    flush()
    return notes


def _merge_nearby(notes: list[ExtractedNote]) -> list[ExtractedNote]:
    if not notes:
        return []
    merged: list[ExtractedNote] = [notes[0]]
    for note in notes[1:]:
        previous = merged[-1]
        gap = note.start - (previous.start + previous.duration)
        if note.note == previous.note and gap <= MERGE_GAP_SECONDS:
            end = note.start + note.duration
            duration = end - previous.start
            weight_prev = previous.duration
            weight_next = note.duration
            total = max(weight_prev + weight_next, 1e-6)
            merged[-1] = ExtractedNote(
                note=previous.note,
                name=previous.name,
                start=previous.start,
                duration=round(duration, 4),
                velocity=int(round((previous.velocity * weight_prev + note.velocity * weight_next) / total)),
                confidence=round((previous.confidence * weight_prev + note.confidence * weight_next) / total, 4),
            )
        else:
            merged.append(note)
    return merged


def _velocity_from_rms(energies: list[float]) -> int:
    if not energies:
        return 80
    rms = float(np.mean(energies))
    scaled = 48 + (rms / 0.25) * 72
    return int(np.clip(round(scaled), 40, 120))
