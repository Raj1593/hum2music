"""Schema v2 manifests. Recordings and reference curves are only ever read."""

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import soundfile as sf

from benchmark.dataset import ID_PATTERN, KINDS, DatasetError, _check_consent, _number, _require, _text, probe, sha256_file

SCHEMA_VERSION = 2
CATEGORIES = ("octave", "quiet", "negative", "slide", "expression", "timing", "long")
NOISE_TYPES = ("none", "white", "pink", "brown", "hum", "clicks")
MIN_SECONDS = 0.12
MAX_SECONDS = 60
CURVE_HOP = 0.01


@dataclass(frozen=True)
class Glide:
    pitch: float  # pitch at the outer end of the glide
    seconds: float
    between: bool = False  # half of a glide joining two adjacent notes


@dataclass(frozen=True)
class Vibrato:
    rate_hz: float
    depth_cents: float  # peak deviation from the centre


@dataclass(frozen=True)
class RefNote:
    pitch: float
    onset: float
    offset: float
    level_dbfs: float | None = None
    glide_in: Glide | None = None
    glide_out: Glide | None = None
    vibrato: Vibrato | None = None
    dynamics: tuple[tuple[float, float], ...] = ()  # (position 0..1, dB)
    legato: bool = False  # joined to the previous note without a break
    has_slide: bool | None = None  # optional tag for hand-labelled audio


@dataclass(frozen=True)
class Curves:
    """Reference curves. Frame i is at i * hop. NaN marks unvoiced frames."""

    hop: float
    midi: np.ndarray
    level_db: np.ndarray


@dataclass(frozen=True)
class Recording:
    id: str
    path: Path
    sha256: str
    sample_rate: int
    frames: int
    category: str
    subcategory: str
    negative: bool
    notes: tuple[RefNote, ...]
    curves: Curves | None = None
    curves_path: Path | None = None
    curves_sha256: str | None = None
    metadata: dict = field(default_factory=dict)

    @property
    def duration(self) -> float:
        return self.frames / self.sample_rate


@dataclass(frozen=True)
class Dataset:
    kind: str
    name: str
    recordings: tuple[Recording, ...]


def write_curves(path: Path, curves: Curves) -> None:
    def clean(values, digits):
        return [None if not math.isfinite(v) else round(float(v), digits) for v in values]

    path.write_text(json.dumps({"hop": curves.hop, "midi": clean(curves.midi, 4), "level_db": clean(curves.level_db, 2)},
                               separators=(",", ":")), encoding="utf-8")


def _read_curves(path: Path, rid: str, duration: float) -> Curves:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        hop = _number(raw["hop"], rid, "curves.hop")
        arrays = [np.array([np.nan if v is None else _number(v, rid, "curve value") for v in raw[k]], dtype=float)
                  for k in ("midi", "level_db")]
    except DatasetError:
        raise
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise DatasetError(f"{rid}: cannot read curves ({exc})") from exc
    _require(0.001 <= hop <= 0.05, rid, "curves.hop out of range")
    _require(len(arrays[0]) == len(arrays[1]) and abs(len(arrays[0]) * hop - duration) <= hop + 1e-9, rid,
             "curves length does not match the audio")
    _require(np.array_equal(np.isfinite(arrays[0]), np.isfinite(arrays[1])), rid, "curve voicing mismatch")
    return Curves(hop, *arrays)


def _inside(root: Path, name: str, rid: str) -> Path:
    path = (root / name).resolve()
    _require(path.is_relative_to(root), rid, "file must be inside the dataset directory")
    _require(path.is_file(), rid, f"missing file {name}")
    return path


def _pitch(value, where, name="pitch") -> float:
    value = _number(value, where, name)
    _require(0 <= value <= 127, where, f"{name} must be a MIDI number from 0 to 127")
    return value


def _obj(value, where) -> dict:
    _require(isinstance(value, dict), where, "must be an object")
    return value


def _glide(raw, where, length) -> Glide | None:
    if raw is None:
        return None
    raw = _obj(raw, where)
    seconds = _number(raw.get("seconds"), where, "seconds")
    _require(0 < seconds <= length + 1e-9, where, "glide must fit inside the note")
    between = raw.get("between", False)
    _require(isinstance(between, bool), where, "between must be true or false")
    return Glide(_pitch(raw.get("pitch"), where), seconds, between)


def _note(raw, where, duration) -> RefNote:
    raw = _obj(raw, where)
    pitch = _pitch(raw.get("pitch"), where)
    onset, offset = _number(raw.get("onset"), where, "onset"), _number(raw.get("offset"), where, "offset")
    _require(0 <= onset < offset <= duration, where, "need 0 <= onset < offset <= duration")
    length = offset - onset
    g_in = _glide(raw.get("glide_in"), f"{where}.glide_in", length)
    g_out = _glide(raw.get("glide_out"), f"{where}.glide_out", length)
    _require(sum(g.seconds for g in (g_in, g_out) if g) <= length + 1e-9, where, "glides overlap")
    vibrato = raw.get("vibrato")
    if vibrato is not None:
        vibrato = _obj(vibrato, f"{where}.vibrato")
        vibrato = Vibrato(_number(vibrato.get("rate_hz"), where, "rate_hz"), _number(vibrato.get("depth_cents"), where, "depth_cents"))
        _require(0 < vibrato.rate_hz <= 20 and 0 < vibrato.depth_cents <= 600, where, "vibrato out of range")
    dynamics = raw.get("dynamics", [])
    _require(isinstance(dynamics, list) and all(isinstance(p, list) and len(p) == 2 for p in dynamics), where, "invalid dynamics")
    dynamics = tuple((_number(a, where, "dynamics"), _number(b, where, "dynamics")) for a, b in dynamics)
    _require(all(0 <= a <= 1 for a, _ in dynamics) and all(x[0] < y[0] for x, y in zip(dynamics, dynamics[1:])), where, "invalid dynamics")
    level = raw.get("level_dbfs")
    if level is not None:
        level = _number(level, where, "level_dbfs")
        _require(-120 <= level <= 0, where, "level_dbfs out of range")
    legato, has_slide = raw.get("legato", False), raw.get("has_slide")
    _require(isinstance(legato, bool) and (has_slide is None or isinstance(has_slide, bool)), where, "invalid flag")
    return RefNote(pitch, onset, offset, level, g_in, g_out, vibrato, dynamics, legato, has_slide)


def _recording(entry, root: Path, kind: str) -> Recording:
    entry = _obj(entry, "manifest")
    rid = _text(entry, "id", "recording")
    _require(bool(ID_PATTERN.fullmatch(rid)), rid, "invalid id")
    path = _inside(root, _text(entry, "file", rid), rid)
    category = entry.get("category")
    _require(category in CATEGORIES, rid, f"category must be one of {', '.join(CATEGORIES)}")
    subcategory = _text(entry, "subcategory", rid)
    negative = entry.get("negative", False)
    _require(isinstance(negative, bool) and negative == (category == "negative"), rid, "negative must be true exactly for the negative category")

    metadata = _obj(entry.get("metadata"), f"{rid}.metadata")
    if kind == "real":
        for name in ("performer_id", "device", "environment", "annotator"):
            _text(metadata, name, f"{rid}.metadata")
        _check_consent(entry, rid)
    else:
        _require(type(metadata.get("seed")) is int, rid, "metadata.seed is required")
        _require(metadata.get("noise") in NOISE_TYPES, rid, "invalid metadata.noise")
    for name in ("snr_db", "tempo_bpm"):
        if metadata.get(name) is not None:
            _number(metadata[name], rid, f"metadata.{name}")

    actual = probe(path)
    _require(entry.get("sha256") == actual["sha256"], rid, "sha256 mismatch: the recording changed or was not registered")
    _require(entry.get("sample_rate") == actual["sample_rate"], rid, f"sample_rate should be {actual['sample_rate']}")
    frames, rate = sf.info(str(path)).frames, actual["sample_rate"]
    _require(entry.get("frames") == frames, rid, f"frames should be {frames}")
    duration = frames / rate
    _require(MIN_SECONDS <= duration and frames <= MAX_SECONDS * rate, rid, "duration must be between 0.12 and 60 seconds")

    raw_notes = entry.get("notes")
    _require(isinstance(raw_notes, list), rid, "notes must be a list")
    _require(bool(raw_notes) != negative, rid, "negative clips need no notes and all others need at least one")
    notes = tuple(_note(n, f"{rid}.notes[{i}]", duration) for i, n in enumerate(raw_notes))
    _require(all(b.onset >= a.offset for a, b in zip(notes, notes[1:])), rid, "notes must be ordered and must not overlap")
    for i, n in enumerate(notes):
        if n.glide_out and n.glide_out.between:
            nxt = notes[i + 1] if i + 1 < len(notes) else None
            _require(nxt is not None and nxt.glide_in is not None and nxt.glide_in.between and nxt.onset == n.offset, rid, "unpaired between-note glide")
        if n.glide_in and n.glide_in.between:
            _require(i > 0 and notes[i - 1].glide_out is not None and notes[i - 1].glide_out.between, rid, "unpaired between-note glide")

    curves = cpath = csha = None
    if entry.get("curves") is not None or kind == "synthetic":
        c = _obj(entry.get("curves"), f"{rid}.curves")
        cpath = _inside(root, _text(c, "file", f"{rid}.curves"), rid)
        csha = sha256_file(cpath)
        _require(c.get("sha256") == csha, rid, "curves sha256 mismatch")
        curves = _read_curves(cpath, rid, duration)
    return Recording(rid, path, actual["sha256"], rate, frames, category, subcategory, negative, notes, curves, cpath, csha, metadata)


def load_dataset(manifest: Path, expected_kind: str) -> Dataset:
    manifest = Path(manifest)
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise DatasetError(f"cannot read {manifest}: {exc}") from exc
    _require(isinstance(data, dict) and data.get("schema_version") == SCHEMA_VERSION, str(manifest), "unsupported schema_version")
    _require(expected_kind in KINDS and data.get("kind") == expected_kind, str(manifest), f"expected a {expected_kind} dataset, found {data.get('kind')!r}")
    entries = data.get("recordings")
    _require(isinstance(entries, list), str(manifest), "recordings must be a list")
    root = manifest.parent.resolve()
    recordings = tuple(_recording(e, root, expected_kind) for e in entries)
    _require(len({r.id for r in recordings}) == len(recordings), str(manifest), "duplicate recording id")
    _require(len({r.sha256 for r in recordings}) == len(recordings), str(manifest), "duplicate audio file")
    return Dataset(expected_kind, str(data.get("name", manifest.parent.name)), recordings)
