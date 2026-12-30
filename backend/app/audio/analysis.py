from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.audio.pitch import PitchTrack, midi_note_name
from app.audio.segment import SegmentedNote


@dataclass(frozen=True)
class UncertainSection:
    start: float
    end: float
    reason: str


@dataclass(frozen=True)
class AnalysisSummary:
    duration: float
    pitch_min_hz: float | None
    pitch_max_hz: float | None
    pitch_min_note: str | None
    pitch_max_note: str | None
    note_count: int
    average_pitch_confidence: float | None
    average_pitch_confidence_definition: str
    unvoiced_ratio: float
    voiced_ratio: float
    uncertain_note_count: int
    uncertain_sections: list[UncertainSection]
    reference_hz: float
    processing_status: str
    algorithm: str


CONFIDENCE_DEFINITION = (
    "Mean of per-note confidence scores. Each note score combines pYIN voicing probability, "
    "local pitch stability in cents, and frame energy relative to the estimated noise floor. "
    "This is not a measured transcription accuracy percentage."
)


def summarize_analysis(
    *,
    duration: float,
    track: PitchTrack | None,
    notes: list[SegmentedNote],
    silent: bool,
    reference_hz: float,
    algorithm: str,
) -> AnalysisSummary:
    if silent or track is None:
        return AnalysisSummary(
            duration=round(duration, 4),
            pitch_min_hz=None,
            pitch_max_hz=None,
            pitch_min_note=None,
            pitch_max_note=None,
            note_count=0,
            average_pitch_confidence=None,
            average_pitch_confidence_definition=CONFIDENCE_DEFINITION,
            unvoiced_ratio=1.0,
            voiced_ratio=0.0,
            uncertain_note_count=0,
            uncertain_sections=[UncertainSection(0.0, round(duration, 4), "silence")] if duration > 0 else [],
            reference_hz=reference_hz,
            processing_status="completed",
            algorithm=algorithm,
        )

    voiced = track.voiced
    voiced_ratio = float(np.mean(voiced)) if voiced.size else 0.0
    unvoiced_ratio = 1.0 - voiced_ratio
    voiced_f0 = track.f0_hz[np.isfinite(track.f0_hz)]
    pitch_min_hz = float(np.min(voiced_f0)) if voiced_f0.size else None
    pitch_max_hz = float(np.max(voiced_f0)) if voiced_f0.size else None
    if np.any(voiced):
        voiced_midi = track.midi[voiced]
        voiced_midi = voiced_midi[np.isfinite(voiced_midi)]
        pitch_min_note = midi_note_name(int(np.clip(round(float(np.min(voiced_midi))), 0, 127))) if voiced_midi.size else None
        pitch_max_note = midi_note_name(int(np.clip(round(float(np.max(voiced_midi))), 0, 127))) if voiced_midi.size else None
    else:
        pitch_min_note = None
        pitch_max_note = None
    if notes:
        average_confidence = float(np.mean([note.confidence for note in notes]))
        uncertain_count = sum(1 for note in notes if note.uncertain)
    else:
        average_confidence = None
        uncertain_count = 0

    sections = _uncertain_sections(track, duration)
    return AnalysisSummary(
        duration=round(duration, 4),
        pitch_min_hz=None if pitch_min_hz is None else round(pitch_min_hz, 3),
        pitch_max_hz=None if pitch_max_hz is None else round(pitch_max_hz, 3),
        pitch_min_note=pitch_min_note,
        pitch_max_note=pitch_max_note,
        note_count=len(notes),
        average_pitch_confidence=None if average_confidence is None else round(average_confidence, 4),
        average_pitch_confidence_definition=CONFIDENCE_DEFINITION,
        unvoiced_ratio=round(unvoiced_ratio, 4),
        voiced_ratio=round(voiced_ratio, 4),
        uncertain_note_count=uncertain_count,
        uncertain_sections=sections,
        reference_hz=reference_hz,
        processing_status="completed",
        algorithm=algorithm,
    )


def _uncertain_sections(track: PitchTrack, duration: float) -> list[UncertainSection]:
    sections: list[UncertainSection] = []
    if track.times.size == 0:
        return sections
    labels: list[str | None] = []
    for index in range(len(track.times)):
        if not track.voiced[index]:
            labels.append("unvoiced")
        elif track.confidence[index] < 0.5:
            labels.append("low-confidence")
        else:
            labels.append(None)

    start = None
    current = None
    for index, label in enumerate(labels):
        time = float(track.times[index])
        if label != current:
            if current and start is not None:
                sections.append(UncertainSection(round(start, 4), round(time, 4), current))
            current = label
            start = time if label else None
    if current and start is not None:
        sections.append(UncertainSection(round(start, 4), round(duration, 4), current))
    return _merge_short_sections(sections)


def _merge_short_sections(sections: list[UncertainSection]) -> list[UncertainSection]:
    merged: list[UncertainSection] = []
    for section in sections:
        if section.end - section.start < 0.04:
            continue
        if merged and merged[-1].reason == section.reason and section.start - merged[-1].end <= 0.05:
            previous = merged[-1]
            merged[-1] = UncertainSection(previous.start, section.end, previous.reason)
        else:
            merged.append(section)
    return merged
