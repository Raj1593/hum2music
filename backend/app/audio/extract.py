from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from app.audio.analysis import AnalysisSummary, summarize_analysis
from app.audio.pitch import DEFAULT_A4_HZ, PitchTrack, midi_note_name, track_pitch
from app.audio.preprocess import (
    ANALYSIS_SR,
    AudioDecodeError,
    AudioValidationError,
    frame_rms,
    load_mono,
    preprocess_audio,
)
from app.audio.segment import SegmentedNote, segment_notes

# Re-exported for tests and older imports.
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
ALGORITHM = "librosa.pyin"


@dataclass(frozen=True)
class ExtractedNote:
    note: int
    name: str
    start: float
    duration: float
    velocity: int
    confidence: float
    midi_float: float = 0.0
    cents_offset: float = 0.0
    uncertain: bool = False
    slides: tuple = ()
    vibrato: object | None = None
    pitch_curve: tuple | None = None


@dataclass(frozen=True)
class ExtractionResult:
    status: str
    sample_rate: int
    original_sample_rate: int
    duration: float
    algorithm: str
    notes: list[ExtractedNote]
    analysis: AnalysisSummary
    reference_hz: float = DEFAULT_A4_HZ


def extract_midi_from_file(
    path: str | Path,
    *,
    max_duration_seconds: float,
    min_duration_seconds: float,
    analysis_sample_rate: int = ANALYSIS_SR,
    reference_hz: float = DEFAULT_A4_HZ,
) -> ExtractionResult:
    audio, original_sr = load_mono(path)
    duration = float(len(audio) / original_sr) if original_sr else 0.0
    if duration < min_duration_seconds:
        raise AudioValidationError(
            f"Audio is too short ({duration:.2f}s). Record at least {min_duration_seconds:.2f}s."
        )
    if duration > max_duration_seconds:
        raise AudioValidationError(
            f"Audio is too long ({duration:.2f}s). Maximum duration is {max_duration_seconds:.0f}s."
        )

    prepared = preprocess_audio(audio, original_sr, analysis_sample_rate=analysis_sample_rate)
    reference = float(reference_hz) if reference_hz and reference_hz > 0 else DEFAULT_A4_HZ

    if prepared.silent:
        analysis = summarize_analysis(
            duration=duration,
            track=None,
            notes=[],
            silent=True,
            reference_hz=reference,
            algorithm=ALGORITHM,
        )
        return ExtractionResult(
            status="completed",
            sample_rate=prepared.sample_rate,
            original_sample_rate=prepared.original_sample_rate,
            duration=round(duration, 4),
            algorithm=ALGORITHM,
            notes=[],
            analysis=analysis,
            reference_hz=reference,
        )

    rms_frames = frame_rms(prepared.samples, prepared.sample_rate)
    noise_floor = float(np.percentile(rms_frames, 15)) if rms_frames.size else prepared.noise_floor
    track = track_pitch(
        prepared.samples,
        prepared.sample_rate,
        reference_hz=reference,
        noise_floor=noise_floor,
        low_level=prepared.low_level,
        drone_hz=prepared.drone_hz,
        fallback_audio=prepared.fallback_samples,
    )
    segmented = segment_notes(track)
    notes = [_to_extracted(note) for note in segmented]
    analysis = summarize_analysis(
        duration=duration,
        track=track,
        notes=segmented,
        silent=False,
        reference_hz=reference,
        algorithm=ALGORITHM,
    )
    return ExtractionResult(
        status="completed",
        sample_rate=prepared.sample_rate,
        original_sample_rate=prepared.original_sample_rate,
        duration=round(duration, 4),
        algorithm=ALGORITHM,
        notes=notes,
        analysis=analysis,
        reference_hz=reference,
    )


def _to_extracted(note: SegmentedNote) -> ExtractedNote:
    return ExtractedNote(
        note=note.note,
        name=note.name,
        start=note.start,
        duration=note.duration,
        velocity=note.velocity,
        confidence=note.confidence,
        midi_float=note.midi_float,
        cents_offset=note.cents_offset,
        uncertain=note.uncertain,
        slides=note.slides,
        vibrato=note.vibrato,
        pitch_curve=note.pitch_curve,
    )


__all__ = [
    "ANALYSIS_SR",
    "ALGORITHM",
    "AudioDecodeError",
    "AudioValidationError",
    "ExtractedNote",
    "ExtractionResult",
    "PitchTrack",
    "extract_midi_from_file",
    "midi_note_name",
]
