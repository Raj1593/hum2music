"""Reads transcriber output and declares which optional outputs exist."""

import math
from dataclasses import dataclass, field, fields, is_dataclass

import numpy as np

from benchmark.v2.schema import Vibrato

# Optional attributes a transcriber note may carry. ExtractedNote now provides slides, vibrato and pitch_curve.
OPTIONAL_FIELDS = {"slides": "slides", "vibrato": "vibrato", "contour": "pitch_curve"}


@dataclass(frozen=True)
class EstGlide:
    position: str  # "in", "out" or "between" (attached to the note before the glide)
    direction: int  # +1 up, -1 down


@dataclass(frozen=True)
class EstNote:
    pitch: float
    onset: float
    offset: float
    midi_float: float | None = None
    velocity: float | None = None
    slides: tuple[EstGlide, ...] = ()
    vibrato: Vibrato | None = None
    contour: tuple[float, np.ndarray] | None = None  # (hop seconds, absolute MIDI from onset)


@dataclass(frozen=True)
class Estimate:
    notes: tuple[EstNote, ...]
    supports: frozenset[str] = field(default_factory=frozenset)


def _finite(v) -> bool:
    return isinstance(v, (int, float, np.integer, np.floating)) and not isinstance(v, bool) and math.isfinite(v)


def valid_midi_float(note, midi_float, cents_offset) -> float | None:
    """Accept fractional pitch only when it is present and agrees with the note it belongs to."""
    if not (_finite(midi_float) and _finite(cents_offset)):
        return None
    if abs(midi_float - note) > 0.5 + 1e-3 or abs((midi_float - note) * 100 - cents_offset) > 0.1:
        return None
    return float(midi_float)


def capabilities(note_type) -> frozenset[str]:
    names = {f.name for f in fields(note_type)} if is_dataclass(note_type) else set(getattr(note_type, "__annotations__", {}))
    caps = {cap for cap, attr in OPTIONAL_FIELDS.items() if attr in names}
    if {"midi_float", "cents_offset"} <= names:
        caps.add("midi_float")
    if "velocity" in names:
        caps.add("velocity")
    return frozenset(caps)


def adapt(result, note_type) -> Estimate:
    caps = capabilities(note_type)
    out = []
    for n in result.notes:
        start = float(n.start)
        out.append(EstNote(
            pitch=float(n.note), onset=start, offset=start + float(n.duration),
            midi_float=valid_midi_float(n.note, n.midi_float, n.cents_offset) if "midi_float" in caps else None,
            velocity=float(n.velocity) if "velocity" in caps else None,
            slides=tuple(n.slides or ()) if "slides" in caps else (),
            vibrato=n.vibrato if "vibrato" in caps else None,
            contour=n.pitch_curve if "contour" in caps else None,
        ))
    return Estimate(tuple(out), caps)


def transcribe(path, conditions: dict) -> Estimate:
    from app.audio.extract import ExtractedNote, extract_midi_from_file

    return adapt(extract_midi_from_file(path, **conditions), ExtractedNote)


def track(path, conditions: dict):
    """Recompute the internal pitch track exactly as extract_midi_from_file does. None for silence."""
    from app.audio.pitch import track_pitch
    from app.audio.preprocess import frame_rms, load_mono, preprocess_audio

    audio, sr = load_mono(path)
    prepared = preprocess_audio(audio, sr, analysis_sample_rate=conditions["analysis_sample_rate"])
    if prepared.silent:
        return None
    rms = frame_rms(prepared.samples, prepared.sample_rate)
    floor = float(np.percentile(rms, 15)) if rms.size else prepared.noise_floor
    return track_pitch(prepared.samples, prepared.sample_rate, reference_hz=conditions["reference_hz"], noise_floor=floor,
                       low_level=prepared.low_level, drone_hz=prepared.drone_hz, fallback_audio=prepared.fallback_samples)
