"""Keep slides, bends and vibrato inside the note they belong to."""

from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np

from app.audio.pitch import MAX_MIDI, MIN_MIDI, PitchTrack, midi_note_name

TRANSIT_MAX_SECONDS = 0.22
HELD_MIN_SECONDS = 0.22
TRANSIT_STABLE = 0.65
TRANSIT_NEAR = 0.65
HELD_NEAR = 0.85
HELD_SLOPE = 2.5
MAX_JOIN_GAP = 0.22
BEND_MAX_SECONDS = 0.55
SLIDE_MIN_SEMITONES = 0.8
VIBRATO_MIN_SECONDS = 0.45
VIBRATO_MIN_DEPTH = 18.0
VIBRATO_MIN_RATE = 3.5
VIBRATO_MAX_RATE = 9.0


@dataclass(frozen=True)
class Slide:
    position: str
    direction: int


@dataclass(frozen=True)
class Vibrato:
    rate_hz: float
    depth_cents: float


def apply_expression(notes: list, track: PitchTrack) -> list:
    if not notes:
        return notes
    notes = _merge_bends(notes, track)
    notes = _merge_slides(notes, track)
    return [_annotate(note, notes, index, track) for index, note in enumerate(notes)]


def _frames(track: PitchTrack, start: float, end: float) -> np.ndarray:
    return np.flatnonzero((track.times >= start) & (track.times < end))


def _midi_span(track: PitchTrack, start: float, end: float) -> np.ndarray:
    idx = _frames(track, start, end)
    if idx.size == 0:
        return np.array([])
    midi = track.midi[idx]
    return midi[np.isfinite(midi)]


def _motion(note, track: PitchTrack) -> tuple[float, float, float] | None:
    seg = _midi_span(track, note.start, note.start + note.duration)
    if seg.size < 3 or note.duration <= 0:
        return None
    slope = float((seg[-1] - seg[0]) / note.duration)
    near = float(np.mean(np.abs(seg - note.note) <= 0.35))
    stable = float(np.mean(np.abs(seg - np.median(seg)) <= 0.25))
    return slope, near, stable


def _is_transit(note, track: PitchTrack) -> bool:
    if note.duration > TRANSIT_MAX_SECONDS or _is_held(note, track):
        return False
    motion = _motion(note, track)
    if motion is None:
        return False
    _, near, stable = motion
    return stable <= TRANSIT_STABLE or near <= TRANSIT_NEAR


def _is_held(note, track: PitchTrack) -> bool:
    if note.duration < HELD_MIN_SECONDS:
        return False
    motion = _motion(note, track)
    if motion is None:
        return note.duration >= 0.45
    slope, near, _stable = motion
    return note.duration >= 0.45 or (near >= HELD_NEAR and abs(slope) < HELD_SLOPE)


def _gap(left, right) -> float:
    return right.start - (left.start + left.duration)


def _voiced_between(track: PitchTrack, start: float, end: float) -> bool:
    if end <= start:
        return True
    idx = _frames(track, start, end)
    if idx.size == 0:
        return False
    return float(np.mean(track.voiced[idx])) >= 0.7


def _rebuild(track: PitchTrack, start: float, end: float, source) -> object:
    idx = _frames(track, start, end)
    energies = [float(track.rms[i]) for i in idx] if idx.size else []
    conf = track.confidence[idx] if idx.size else np.array([])
    conf = conf[conf > 0]
    confidence = float(np.mean(conf)) if conf.size else source.confidence
    midi_float = float(source.midi_float)
    rounded = int(np.clip(source.note, MIN_MIDI, MAX_MIDI))
    cents = (midi_float - rounded) * 100.0
    duration = max(track.hop_seconds, end - start)
    velocity = source.velocity
    if energies:
        rms = float(np.mean(energies))
        velocity = int(np.clip(round(48 + (rms / 0.25) * 72), 40, 120))
    return replace(
        source,
        note=rounded,
        name=midi_note_name(rounded),
        start=round(start, 4),
        duration=round(duration, 4),
        velocity=velocity,
        confidence=round(confidence, 4),
        midi_float=round(midi_float, 4),
        cents_offset=round(cents, 2),
        uncertain=confidence < 0.55 or abs(cents) > 40.0,
        slides=(),
        vibrato=None,
        pitch_curve=None,
    )


def _merge_bends(notes: list, track: PitchTrack) -> list:
    if len(notes) < 3:
        return notes
    merged = [notes[0]]
    index = 1
    while index < len(notes) - 1:
        previous, current, following = merged[-1], notes[index], notes[index + 1]
        if (
            previous.note == following.note
            and current.note != previous.note
            and abs(current.note - previous.note) == 1
            and current.duration <= BEND_MAX_SECONDS
            and _gap(previous, current) <= 0.04
            and _gap(current, following) <= 0.04
        ):
            motion = _motion(current, track)
            span = _midi_span(track, previous.start, following.start + following.duration)
            excursion = float(np.max(np.abs(span - previous.midi_float))) if span.size else 0.0
            held_neighbor = _is_held(current, track) or (
                motion is not None and motion[1] >= 0.88 and abs(motion[0]) < 3.0 and current.duration >= 0.18
            )
            if excursion >= 0.55 and not held_neighbor:
                end = following.start + following.duration
                merged[-1] = _rebuild(track, previous.start, end, previous)
                index += 2
                continue
        merged.append(current)
        index += 1
    if index == len(notes) - 1:
        merged.append(notes[-1])
    return merged


def _monotonic_toward(pitches: list[int], target: int) -> bool:
    if not pitches:
        return False
    direction = np.sign(target - pitches[0])
    if direction == 0:
        return False
    path = pitches + [target]
    steps = np.diff(path)
    return bool(np.all(steps * direction >= 0) and np.any(steps != 0))


def _monotonic_away(source: int, pitches: list[int]) -> bool:
    if not pitches:
        return False
    direction = np.sign(pitches[0] - source)
    if direction == 0:
        direction = np.sign(pitches[-1] - source)
    if direction == 0:
        return False
    path = [source] + pitches
    steps = np.diff(path)
    return bool(np.all(steps * direction >= 0) and np.any(steps != 0))


def _joinable(left, right, track: PitchTrack) -> bool:
    gap = _gap(left, right)
    if gap < -0.02 or gap > MAX_JOIN_GAP:
        return False
    if gap <= max(0.025, track.hop_seconds * 2):
        return True
    return _voiced_between(track, left.start + left.duration, right.start)


def _merge_slides(notes: list, track: PitchTrack) -> list:
    notes = _merge_between(notes, track)
    notes = _merge_lead_ins(notes, track)
    return _merge_lead_outs(notes, track)


def _merge_lead_ins(notes: list, track: PitchTrack) -> list:
    merged: list = []
    index = 0
    while index < len(notes):
        run = []
        cursor = index
        while cursor < len(notes) and _is_transit(notes[cursor], track):
            if run and not _joinable(run[-1], notes[cursor], track):
                break
            run.append(notes[cursor])
            cursor += 1
        if run and cursor < len(notes) and _is_held(notes[cursor], track) and _joinable(run[-1], notes[cursor], track):
            held = notes[cursor]
            if _monotonic_toward([n.note for n in run], held.note):
                merged.append(_rebuild(track, run[0].start, held.start + held.duration, held))
                index = cursor + 1
                continue
        if run:
            merged.extend(run)
            index = cursor
            continue
        merged.append(notes[index])
        index += 1
    return merged


def _merge_lead_outs(notes: list, track: PitchTrack) -> list:
    merged: list = []
    index = 0
    while index < len(notes):
        note = notes[index]
        if _is_held(note, track) and index + 1 < len(notes) and _is_transit(notes[index + 1], track):
            run = []
            cursor = index + 1
            while cursor < len(notes) and _is_transit(notes[cursor], track):
                previous = note if not run else run[-1]
                if not _joinable(previous, notes[cursor], track):
                    break
                run.append(notes[cursor])
                cursor += 1
            joins_next = bool(run) and cursor < len(notes) and _joinable(run[-1], notes[cursor], track)
            if run and not joins_next and _monotonic_away(note.note, [n.note for n in run]):
                end = run[-1].start + run[-1].duration
                merged.append(_rebuild(track, note.start, end, note))
                index = cursor
                continue
        merged.append(note)
        index += 1
    return merged


def _merge_between(notes: list, track: PitchTrack) -> list:
    if len(notes) < 3:
        return notes
    merged = [notes[0]]
    index = 1
    while index < len(notes) - 1:
        previous, current = merged[-1], notes[index]
        if _is_held(previous, track) and _is_transit(current, track) and _joinable(previous, current, track):
            run = [current]
            cursor = index + 1
            while cursor < len(notes) and _is_transit(notes[cursor], track) and _joinable(run[-1], notes[cursor], track):
                run.append(notes[cursor])
                cursor += 1
            if cursor < len(notes) and _is_held(notes[cursor], track) and _joinable(run[-1], notes[cursor], track):
                following = notes[cursor]
                if _monotonic_toward([previous.note] + [n.note for n in run], following.note):
                    mid = 0.5 * (run[0].start + run[-1].start + run[-1].duration)
                    merged[-1] = _rebuild(track, previous.start, mid, previous)
                    merged.append(_rebuild(track, mid, following.start + following.duration, following))
                    index = cursor + 1
                    continue
        merged.append(current)
        index += 1
    if index == len(notes) - 1:
        merged.append(notes[-1])
    return merged


def _curve(track: PitchTrack, start: float, end: float) -> tuple[float, tuple[float, ...]]:
    idx = _frames(track, start, end)
    values = []
    last = np.nan
    for i in idx:
        value = float(track.midi[i]) if track.voiced[i] and np.isfinite(track.midi[i]) else last
        values.append(value)
        if np.isfinite(value):
            last = value
    if values and not np.isfinite(values[0]):
        finite = next((v for v in values if np.isfinite(v)), 0.0)
        values = [finite if not np.isfinite(v) else v for v in values]
    return float(track.hop_seconds), tuple(round(float(v), 4) for v in values)


def _detect_vibrato(track: PitchTrack, start: float, end: float) -> Vibrato | None:
    if end - start < VIBRATO_MIN_SECONDS:
        return None
    seg = _midi_span(track, start, end)
    if seg.size < 16:
        return None
    times = np.arange(seg.size) * track.hop_seconds
    trend = np.polyval(np.polyfit(times, seg, 1), times)
    centred = seg - trend
    signs = np.sign(centred - float(np.median(centred)))
    signs[signs == 0] = 1
    if int(np.sum(signs[1:] != signs[:-1])) < 8:
        return None
    depth = float((np.percentile(centred, 98) - np.percentile(centred, 2)) * 50.0)
    if depth < VIBRATO_MIN_DEPTH:
        return None
    centred = centred - float(np.mean(centred))
    corr = np.correlate(centred, centred, mode="full")[centred.size - 1 :]
    if corr[0] <= 0:
        return None
    corr = corr / corr[0]
    min_lag = max(1, int(round(1.0 / VIBRATO_MAX_RATE / track.hop_seconds)))
    max_lag = min(corr.size - 1, int(round(1.0 / VIBRATO_MIN_RATE / track.hop_seconds)))
    if max_lag <= min_lag:
        return None
    lag = min_lag + int(np.argmax(corr[min_lag : max_lag + 1]))
    if corr[lag] < 0.50:
        return None
    rate = 1.0 / (lag * track.hop_seconds)
    if not (VIBRATO_MIN_RATE <= rate <= VIBRATO_MAX_RATE):
        return None
    if not _periodic_enough(centred, times, rate, depth, lag in (min_lag, max_lag)):
        return None
    return Vibrato(rate_hz=round(float(rate), 3), depth_cents=round(depth, 2))


def _periodic_enough(centred: np.ndarray, times: np.ndarray, rate: float, depth: float, boundary: bool) -> bool:
    """Reject a weak peak that a single sine does not explain, unless the swing is wide."""
    wave = 2 * np.pi * rate
    basis = np.column_stack([np.sin(wave * times), np.cos(wave * times), np.ones_like(times)])
    coef, *_ = np.linalg.lstsq(basis, centred, rcond=None)
    fit = basis @ coef
    total = float(np.sum((centred - np.mean(centred)) ** 2))
    explained = 1.0 - float(np.sum((centred - fit) ** 2)) / total if total > 0 else 0.0
    if explained >= 0.55:
        return True
    return depth >= 45.0 and not boundary


def _edge_pitch(track: PitchTrack, start: float, end: float, head: bool) -> float | None:
    seg = _midi_span(track, start, end)
    if seg.size < 3:
        return None
    width = max(2, seg.size // 8)
    piece = seg[:width] if head else seg[-width:]
    return float(np.median(piece))


def _annotate(note, notes: list, index: int, track: PitchTrack):
    start, end = note.start, note.start + note.duration
    slides: list[Slide] = []
    centre = float(note.midi_float)
    previous = notes[index - 1] if index else None
    following = notes[index + 1] if index + 1 < len(notes) else None
    joined_prev = previous is not None and _gap(previous, note) <= 0.04
    joined_next = following is not None and _gap(note, following) <= 0.04

    head = _edge_pitch(track, start, end, True)
    tail = _edge_pitch(track, start, end, False)
    if joined_next and tail is not None and following is not None:
        direction = int(np.sign(following.midi_float - centre))
        if direction and abs(following.midi_float - centre) >= SLIDE_MIN_SEMITONES:
            left, right = centre, float(following.midi_float)
            lo, hi = min(left, right) + 0.35, max(left, right) - 0.35
            bridge = _midi_span(track, max(start, end - 0.22), min(following.start + 0.22, following.start + following.duration))
            moving = bridge[(bridge > lo) & (bridge < hi)] if bridge.size else bridge
            if moving.size >= 6:
                slides.append(Slide("between", direction))
    if not joined_prev and head is not None and abs(centre - head) >= SLIDE_MIN_SEMITONES:
        slides.append(Slide("in", int(np.sign(centre - head))))
    if not joined_next and tail is not None and abs(tail - centre) >= SLIDE_MIN_SEMITONES:
        slides.append(Slide("out", int(np.sign(tail - centre))))

    vibrato = None if slides else _detect_vibrato(track, start, end)
    return replace(note, slides=tuple(slides), vibrato=vibrato, pitch_curve=_curve(track, start, end))
