from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.audio.pitch import MAX_MIDI, MIN_MIDI, PitchTrack, is_tail_fragment, midi_note_name

MIN_NOTE_SECONDS = 0.07
MAX_GAP_FILL_SECONDS = 0.045
HOLD_CENTS = 65.0
SWITCH_FRAMES = 4
UNSTABLE_EXCURSION_SECONDS = 0.09
REARTICULATION_RATIO = 0.42
IDENTITY_MEDIAN_WIDTH = 13
UNCERTAIN_CONFIDENCE = 0.55
UNCERTAIN_CENTS = 40.0


@dataclass(frozen=True)
class SegmentedNote:
    note: int
    name: str
    start: float
    duration: float
    velocity: int
    confidence: float
    midi_float: float
    cents_offset: float
    uncertain: bool
    slides: tuple = ()
    vibrato: object | None = None
    pitch_curve: tuple | None = None


def segment_notes(track: PitchTrack) -> list[SegmentedNote]:
    identity = _identity_contour(track)
    filled_voiced = _fill_short_gaps(track.voiced, track.hop_seconds)
    notes = _walk_notes(track, identity, filled_voiced)
    notes = _merge_fragments(notes, track.hop_seconds)
    notes = _absorb_edge_fragments(notes)
    notes = _split_rearticulations(notes, track)
    filtered = [
        note
        for note in notes
        if note.duration >= MIN_NOTE_SECONDS and note.confidence >= 0.28
    ]
    from app.audio.expression import apply_expression

    return apply_expression(filtered, track)


def _identity_contour(track: PitchTrack) -> np.ndarray:
    midi = track.midi.copy()
    midi[~track.voiced] = np.nan
    smoothed = midi.copy()
    half = IDENTITY_MEDIAN_WIDTH // 2
    for index in range(len(midi)):
        window = midi[max(0, index - half) : index + half + 1]
        finite = window[np.isfinite(window)]
        if finite.size:
            smoothed[index] = float(np.median(finite))
        else:
            smoothed[index] = np.nan
    return smoothed


def _fill_short_gaps(voiced: np.ndarray, hop_seconds: float) -> np.ndarray:
    filled = voiced.copy()
    max_gap = max(1, int(round(MAX_GAP_FILL_SECONDS / hop_seconds)))
    index = 0
    length = len(filled)
    while index < length:
        if filled[index]:
            index += 1
            continue
        start = index
        while index < length and not filled[index]:
            index += 1
        gap = index - start
        if start > 0 and index < length and gap <= max_gap:
            filled[start:index] = True
    return filled


def _walk_notes(track: PitchTrack, identity: np.ndarray, voiced: np.ndarray) -> list[SegmentedNote]:
    notes: list[SegmentedNote] = []
    current_note = -1
    start_index = 0
    pending_note = -1
    pending_count = 0
    confidences: list[float] = []
    energies: list[float] = []
    floats: list[float] = []

    def flush(end_index: int) -> None:
        nonlocal current_note, confidences, energies, floats
        if current_note < 0 or not confidences:
            current_note = -1
            confidences, energies, floats = [], [], []
            return
        start = float(track.times[start_index])
        end = float(track.times[min(end_index, len(track.times) - 1)] + track.hop_seconds)
        midi_float = float(np.median(floats)) if floats else float(current_note)
        rounded = int(np.clip(np.rint(midi_float), MIN_MIDI, MAX_MIDI))
        cents = (midi_float - rounded) * 100.0
        confidence = float(np.mean(confidences))
        notes.append(
            SegmentedNote(
                note=rounded,
                name=midi_note_name(rounded),
                start=round(start, 4),
                duration=round(max(track.hop_seconds, end - start), 4),
                velocity=_velocity_from_rms(energies),
                confidence=round(confidence, 4),
                midi_float=round(midi_float, 4),
                cents_offset=round(cents, 2),
                uncertain=confidence < UNCERTAIN_CONFIDENCE or abs(cents) > UNCERTAIN_CENTS,
            )
        )
        current_note = -1
        confidences, energies, floats = [], [], []

    for index, time in enumerate(track.times):
        pitch = identity[index]
        is_voiced = bool(voiced[index]) and np.isfinite(pitch)
        if not is_voiced:
            flush(index)
            pending_note = -1
            pending_count = 0
            continue

        candidate = int(np.clip(np.rint(pitch), MIN_MIDI, MAX_MIDI))
        if current_note < 0:
            current_note = candidate
            start_index = index
            confidences = [float(track.confidence[index])]
            energies = [float(track.rms[index])]
            floats = [float(pitch)]
            pending_note = -1
            pending_count = 0
            continue

        cents_from_current = abs(pitch - current_note) * 100.0
        if cents_from_current <= HOLD_CENTS:
            confidences.append(float(track.confidence[index]))
            energies.append(float(track.rms[index]))
            floats.append(float(pitch))
            pending_note = -1
            pending_count = 0
            continue

        if candidate == pending_note:
            pending_count += 1
        else:
            pending_note = candidate
            pending_count = 1

        if pending_count >= SWITCH_FRAMES:
            excursion = pending_count * track.hop_seconds
            flush(index - pending_count)
            current_note = candidate
            start_index = max(0, index - pending_count + 1)
            slice_start = start_index
            confidences = [float(track.confidence[i]) for i in range(slice_start, index + 1)]
            energies = [float(track.rms[i]) for i in range(slice_start, index + 1)]
            floats = [float(identity[i]) for i in range(slice_start, index + 1) if np.isfinite(identity[i])]
            pending_note = -1
            pending_count = 0
            if excursion < UNSTABLE_EXCURSION_SECONDS and notes:
                # Keep collecting; short switches are handled after the walk by merge/absorb.
                pass
            continue

        confidences.append(float(track.confidence[index]))
        energies.append(float(track.rms[index]))
        floats.append(float(pitch))

    flush(len(track.times) - 1)
    return _absorb_short_excursions(notes)


def _absorb_short_excursions(notes: list[SegmentedNote]) -> list[SegmentedNote]:
    if len(notes) < 3:
        return notes
    absorbed: list[SegmentedNote] = [notes[0]]
    index = 1
    while index < len(notes) - 1:
        previous = absorbed[-1]
        current = notes[index]
        following = notes[index + 1]
        if (
            current.duration <= UNSTABLE_EXCURSION_SECONDS
            and previous.note == following.note
            and current.note != previous.note
        ):
            end = following.start + following.duration
            duration = end - previous.start
            absorbed[-1] = SegmentedNote(
                note=previous.note,
                name=previous.name,
                start=previous.start,
                duration=round(duration, 4),
                velocity=int(round((previous.velocity + following.velocity) / 2)),
                confidence=round((previous.confidence + following.confidence) / 2, 4),
                midi_float=round((previous.midi_float + following.midi_float) / 2, 4),
                cents_offset=round((previous.cents_offset + following.cents_offset) / 2, 2),
                uncertain=previous.uncertain or following.uncertain,
            )
            index += 2
            continue
        absorbed.append(current)
        index += 1
    if index == len(notes) - 1:
        absorbed.append(notes[-1])
    return absorbed


def _absorb_edge_fragments(notes: list[SegmentedNote]) -> list[SegmentedNote]:
    if len(notes) < 2:
        return notes
    working = list(notes)
    first, second = working[0], working[1]
    if first.duration <= 0.12 and abs(first.note - second.note) <= 1 and second.duration >= 0.25:
        working[1] = SegmentedNote(
            note=second.note,
            name=second.name,
            start=first.start,
            duration=round(second.start + second.duration - first.start, 4),
            velocity=second.velocity,
            confidence=round((first.confidence + second.confidence) / 2, 4),
            midi_float=second.midi_float,
            cents_offset=second.cents_offset,
            uncertain=first.uncertain or second.uncertain,
        )
        working = working[1:]
    if len(working) >= 2:
        last, previous = working[-1], working[-2]
        if last.duration <= 0.12 and abs(last.note - previous.note) <= 1 and previous.duration >= 0.25:
            working[-2] = SegmentedNote(
                note=previous.note,
                name=previous.name,
                start=previous.start,
                duration=round(last.start + last.duration - previous.start, 4),
                velocity=previous.velocity,
                confidence=round((previous.confidence + last.confidence) / 2, 4),
                midi_float=previous.midi_float,
                cents_offset=previous.cents_offset,
                uncertain=previous.uncertain or last.uncertain,
            )
            working = working[:-1]
    return working


def _split_rearticulations(notes: list[SegmentedNote], track: PitchTrack) -> list[SegmentedNote]:
    split: list[SegmentedNote] = []
    for note in notes:
        pieces = _split_one(note, track)
        split.extend(pieces)
    return split


def _split_one(note: SegmentedNote, track: PitchTrack) -> list[SegmentedNote]:
    if note.duration < 0.22:
        return [note]
    start_idx = int(np.searchsorted(track.times, note.start, side="left"))
    end_idx = int(np.searchsorted(track.times, note.start + note.duration, side="right"))
    start_idx = max(0, min(start_idx, len(track.rms) - 1))
    end_idx = max(start_idx + 1, min(end_idx, len(track.rms)))
    region = track.rms[start_idx:end_idx]
    if region.size < 8:
        return [note]
    median_energy = float(np.median(region))
    if median_energy <= 1e-6:
        return [note]
    valley_threshold = median_energy * REARTICULATION_RATIO
    valleys: list[int] = []
    in_valley = False
    valley_start = 0
    for offset, value in enumerate(region):
        if value <= valley_threshold:
            if not in_valley:
                in_valley = True
                valley_start = offset
        elif in_valley:
            valley_end = offset
            if 1 <= (valley_end - valley_start) <= int(0.12 / track.hop_seconds) + 1:
                valleys.append((valley_start + valley_end) // 2)
            in_valley = False
    if not valleys:
        return [note]

    cuts = [0] + valleys + [region.size]
    cuts = _drop_tail_cuts(cuts, start_idx, track)
    if len(cuts) == 2:
        return [note]

    pieces: list[SegmentedNote] = []
    for left, right in zip(cuts, cuts[1:]):
        if right - left < 3:
            continue
        abs_start = start_idx + left
        abs_end = start_idx + right
        start = float(track.times[min(abs_start, len(track.times) - 1)])
        end = float(track.times[min(abs_end - 1, len(track.times) - 1)] + track.hop_seconds)
        duration = end - start
        if duration < MIN_NOTE_SECONDS:
            continue
        conf = track.confidence[abs_start:abs_end]
        conf = conf[conf > 0]
        midi_vals = track.midi[abs_start:abs_end]
        midi_vals = midi_vals[np.isfinite(midi_vals)]
        midi_float = float(np.median(midi_vals)) if midi_vals.size else float(note.note)
        rounded = int(np.clip(np.rint(midi_float), MIN_MIDI, MAX_MIDI))
        cents = (midi_float - rounded) * 100.0
        confidence = float(np.mean(conf)) if conf.size else note.confidence
        energies = [float(v) for v in track.rms[abs_start:abs_end]]
        pieces.append(
            SegmentedNote(
                note=rounded,
                name=midi_note_name(rounded),
                start=round(start, 4),
                duration=round(duration, 4),
                velocity=_velocity_from_rms(energies),
                confidence=round(confidence, 4),
                midi_float=round(midi_float, 4),
                cents_offset=round(cents, 2),
                uncertain=confidence < UNCERTAIN_CONFIDENCE or abs(cents) > UNCERTAIN_CENTS,
            )
        )
    return pieces or [note]


def _drop_tail_cuts(cuts: list[int], offset: int, track: PitchTrack) -> list[int]:
    """Keep a decaying tail joined to its note, so the note keeps its full length."""
    if track.guarded is None or not track.guarded.any():
        return cuts
    at = lambda i: float(track.times[min(offset + i, len(track.times) - 1)])
    kept = [cuts[0]]
    for cut, after in zip(cuts[1:-1], cuts[2:]):
        if not is_tail_fragment(track, (at(kept[-1]), at(cut)), (at(cut), at(after))):
            kept.append(cut)
    return kept + [cuts[-1]]


def _merge_fragments(notes: list[SegmentedNote], hop_seconds: float) -> list[SegmentedNote]:
    if not notes:
        return []
    merged: list[SegmentedNote] = [notes[0]]
    max_gap = max(0.06, hop_seconds * 4)
    for note in notes[1:]:
        previous = merged[-1]
        gap = note.start - (previous.start + previous.duration)
        same_pitch = note.note == previous.note
        # Keep repeated notes separate when a gap is present; only glue tiny tracker holes.
        if same_pitch and 0 <= gap <= min(max_gap, 0.045):
            end = note.start + note.duration
            duration = end - previous.start
            weight_prev = previous.duration
            weight_next = note.duration
            total = max(weight_prev + weight_next, 1e-6)
            midi_float = (previous.midi_float * weight_prev + note.midi_float * weight_next) / total
            merged[-1] = SegmentedNote(
                note=previous.note,
                name=previous.name,
                start=previous.start,
                duration=round(duration, 4),
                velocity=int(round((previous.velocity * weight_prev + note.velocity * weight_next) / total)),
                confidence=round((previous.confidence * weight_prev + note.confidence * weight_next) / total, 4),
                midi_float=round(midi_float, 4),
                cents_offset=round((midi_float - previous.note) * 100.0, 2),
                uncertain=previous.uncertain or note.uncertain,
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
