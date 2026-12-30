from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.audio.pitch import DEFAULT_A4_HZ, midi_note_name
from app.audio.segment import SegmentedNote

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
KEY_CONFIDENCE_MIN = 0.62
SCALE_INTERVALS = {
    "major": [0, 2, 4, 5, 7, 9, 11],
    "minor": [0, 2, 3, 5, 7, 8, 10],
}
QUANTIZE_STEPS = {
    "bar": 16,
    "half": 8,
    "quarter": 4,
    "eighth": 2,
    "sixteenth": 1,
    "off": 0,
}


@dataclass(frozen=True)
class KeyEstimate:
    tonic: str | None
    mode: str | None
    label: str | None
    confidence: float
    accepted: bool


@dataclass(frozen=True)
class TuningOptions:
    reference_hz: float = DEFAULT_A4_HZ
    apply_pitch_correction: bool = False
    apply_scale_correction: bool = False
    correction_strength: float = 0.0
    quantize: bool = False
    quantize_resolution: str = "sixteenth"
    tempo_bpm: float = 120.0
    preserve_expression: bool = True
    key_label: str | None = None


@dataclass(frozen=True)
class TunedNote:
    note: int
    name: str
    start: float
    duration: float
    velocity: int
    confidence: float
    midi_float: float
    cents_offset: float
    uncertain: bool
    original_note: int


def estimate_key(notes: list[SegmentedNote] | list[TunedNote]) -> KeyEstimate:
    if len(notes) < 3:
        return KeyEstimate(None, None, None, 0.0, False)
    histogram = np.zeros(12, dtype=np.float64)
    for note in notes:
        histogram[int(note.note) % 12] += max(float(note.duration), 0.05)
    if float(np.sum(histogram)) <= 0:
        return KeyEstimate(None, None, None, 0.0, False)
    histogram = histogram / np.linalg.norm(histogram)

    best_score = -1.0
    best: tuple[int, str] | None = None
    scores: list[float] = []
    for tonic in range(12):
        for mode, profile in (("major", MAJOR_PROFILE), ("minor", MINOR_PROFILE)):
            rotated = np.roll(profile, tonic)
            rotated = rotated / np.linalg.norm(rotated)
            score = float(np.dot(histogram, rotated))
            scores.append(score)
            if score > best_score:
                best_score = score
                best = (tonic, mode)
    if best is None:
        return KeyEstimate(None, None, None, 0.0, False)
    ranked = sorted(scores, reverse=True)
    margin = ranked[0] - ranked[1] if len(ranked) > 1 else ranked[0]
    confidence = float(np.clip(0.55 * best_score + 1.8 * margin, 0.0, 1.0))
    tonic_name = NOTE_NAMES[best[0]]
    label = f"{tonic_name} {best[1]}"
    accepted = confidence >= KEY_CONFIDENCE_MIN
    return KeyEstimate(
        tonic=tonic_name if accepted else None,
        mode=best[1] if accepted else None,
        label=label if accepted else None,
        confidence=round(confidence, 4),
        accepted=accepted,
    )


def tune_notes(notes: list[SegmentedNote], options: TuningOptions) -> tuple[list[TunedNote], KeyEstimate]:
    key = estimate_key(notes)
    chosen_key = options.key_label or (key.label if key.accepted else None)
    tuned: list[TunedNote] = []
    strength = float(np.clip(options.correction_strength, 0.0, 1.0))
    scale_pcs = _scale_pitch_classes(chosen_key) if options.apply_scale_correction and chosen_key else None

    for note in notes:
        midi_float = float(note.midi_float)
        target = float(note.note)
        if options.apply_pitch_correction:
            chromatic = float(np.rint(midi_float))
            if options.preserve_expression and abs(midi_float - chromatic) * 100.0 > 45.0 and note.uncertain:
                target = midi_float
            else:
                target = chromatic
        if scale_pcs is not None:
            scale_target = _nearest_scale_midi(target, scale_pcs)
            if options.preserve_expression and abs(scale_target - target) > 1.0:
                pass
            else:
                target = scale_target
        if not options.apply_pitch_correction and scale_pcs is None:
            corrected = midi_float
            rounded = int(note.note)
        else:
            corrected = midi_float + strength * (target - midi_float)
            rounded = int(np.clip(np.rint(corrected), 0, 127))
        start = float(note.start)
        duration = float(note.duration)
        if options.quantize and options.quantize_resolution != "off":
            start, duration = _quantize_time(start, duration, options.tempo_bpm, options.quantize_resolution)
        tuned.append(
            TunedNote(
                note=rounded,
                name=midi_note_name(rounded),
                start=round(start, 4),
                duration=round(max(duration, 0.03), 4),
                velocity=note.velocity,
                confidence=note.confidence,
                midi_float=round(corrected, 4),
                cents_offset=round((corrected - rounded) * 100.0, 2),
                uncertain=note.uncertain,
                original_note=note.note,
            )
        )
    return tuned, key


def segmented_from_payload(payload: dict) -> SegmentedNote:
    note = int(payload["note"])
    midi_float = float(payload.get("midi_float", note))
    cents = float(payload.get("cents_offset", (midi_float - note) * 100.0))
    confidence = float(payload.get("confidence", 1.0))
    return SegmentedNote(
        note=note,
        name=str(payload.get("name") or midi_note_name(note)),
        start=float(payload["start"]),
        duration=float(payload["duration"]),
        velocity=int(payload.get("velocity", 80)),
        confidence=confidence,
        midi_float=midi_float,
        cents_offset=cents,
        uncertain=bool(payload.get("uncertain", confidence < 0.55)),
    )


def _scale_pitch_classes(label: str | None) -> set[int] | None:
    if not label:
        return None
    parts = label.strip().split()
    if len(parts) != 2:
        return None
    tonic_name, mode = parts[0], parts[1].lower()
    if tonic_name not in NOTE_NAMES or mode not in SCALE_INTERVALS:
        return None
    tonic = NOTE_NAMES.index(tonic_name)
    return {(tonic + interval) % 12 for interval in SCALE_INTERVALS[mode]}


def _nearest_scale_midi(midi_value: float, scale_pcs: set[int]) -> float:
    rounded = int(np.rint(midi_value))
    best = rounded
    best_dist = 99.0
    for candidate in range(rounded - 6, rounded + 7):
        if candidate % 12 in scale_pcs:
            dist = abs(candidate - midi_value)
            if dist < best_dist:
                best = candidate
                best_dist = dist
    return float(best)


def _quantize_time(start: float, duration: float, tempo_bpm: float, resolution: str) -> tuple[float, float]:
    steps = QUANTIZE_STEPS.get(resolution, 1)
    if steps <= 0 or tempo_bpm <= 0:
        return start, duration
    seconds_per_step = 60.0 / tempo_bpm / 4.0
    grid = seconds_per_step * steps
    snapped_start = round(start / grid) * grid
    snapped_duration = max(grid, round(duration / grid) * grid)
    return float(snapped_start), float(snapped_duration)


