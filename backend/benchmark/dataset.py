"""Loading and validation of benchmark manifests. Recordings are only ever read."""

import hashlib
import json
import math
import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import soundfile as sf

SCHEMA_VERSION = 1
KINDS = ("synthetic", "real")
REQUIRED_CATEGORIES = ("quiet", "sustained", "octave_change", "slide", "vibrato")
CATEGORIES = ("standard", *REQUIRED_CATEGORIES)
TARGET_SIZE = (20, 30)
MAX_SECONDS = 60.0
ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class DatasetError(ValueError):
    pass


@dataclass(frozen=True)
class Note:
    pitch: float  # MIDI number; 69 = A4 = 440 Hz
    onset: float
    offset: float
    octave: int | None = None
    slide_from: float | None = None  # pitch at onset when the note glides into `pitch`
    slide_seconds: float = 0.0


@dataclass(frozen=True)
class Recording:
    id: str
    path: Path
    sha256: str
    sample_rate: int
    channels: int
    duration: float
    categories: tuple[str, ...]
    notes: tuple[Note, ...]
    metadata: dict = field(default_factory=dict)


@dataclass(frozen=True)
class Dataset:
    kind: str
    name: str
    recordings: tuple[Recording, ...]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def octave_of(pitch: float) -> int:
    """Scientific pitch octave, where middle C (MIDI 60) is C4."""
    return math.floor(pitch + 0.5) // 12 - 1


def probe(path: Path) -> dict:
    if path.suffix.lower() != ".wav":
        raise DatasetError(f"{path.name}: only WAV recordings are supported")
    try:
        info = sf.info(str(path))
    except Exception as exc:  # noqa: BLE001
        raise DatasetError(f"{path.name}: cannot read audio ({exc})") from exc
    if info.format not in ("WAV", "WAVEX"):
        raise DatasetError(f"{path.name}: content is {info.format}, expected WAV")
    return {
        "sha256": sha256_file(path),
        "sample_rate": info.samplerate,
        "channels": info.channels,
        "duration_seconds": round(info.frames / info.samplerate, 4),
    }


def _require(condition: bool, where: str, message: str) -> None:
    if not condition:
        raise DatasetError(f"{where}: {message}")


def _number(value, where: str, name: str) -> float:
    _require(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value), where, f"{name} must be a number")
    return float(value)


def _text(obj: dict, name: str, where: str) -> str:
    value = obj.get(name)
    _require(isinstance(value, str) and bool(value.strip()), where, f"{name} is required")
    return value


def _note(raw: dict, where: str, duration: float) -> Note:
    _require(isinstance(raw, dict), where, "note must be an object")
    pitch = _number(raw.get("pitch"), where, "pitch")
    onset = _number(raw.get("onset"), where, "onset")
    offset = _number(raw.get("offset"), where, "offset")
    _require(0 <= pitch <= 127, where, "pitch must be a MIDI number from 0 to 127")
    _require(0 <= onset < offset <= duration + 0.001, where, "need 0 <= onset < offset <= duration")
    octave = raw.get("octave")
    if octave is not None:
        _require(type(octave) is int and octave == octave_of(pitch), where, f"octave should be {octave_of(pitch)} for pitch {pitch}")
    slide_from, slide_seconds = raw.get("slide_from"), 0.0
    if slide_from is not None:
        slide_from = _number(slide_from, where, "slide_from")
        slide_seconds = _number(raw.get("slide_seconds"), where, "slide_seconds")
        _require(0 <= slide_from <= 127 and 0 < slide_seconds <= offset - onset, where, "invalid slide")
    return Note(pitch, onset, offset, octave, slide_from, slide_seconds)


def _check_consent(entry: dict, where: str) -> None:
    consent = entry.get("consent")
    _require(isinstance(consent, dict), where, "consent is required for real recordings")
    _require(consent.get("granted") is True, where, "consent.granted must be true")
    _require(consent.get("withdrawn", False) is False, where, "consent was withdrawn; remove this recording")
    for name in ("owner", "license", "record_ref"):
        _text(consent, name, f"{where}.consent")
    try:
        date.fromisoformat(_text(consent, "date", f"{where}.consent"))
    except ValueError as exc:
        raise DatasetError(f"{where}.consent: date must be YYYY-MM-DD") from exc


def _recording(entry: dict, root: Path, kind: str) -> Recording:
    _require(isinstance(entry, dict), "manifest", "recording must be an object")
    rid = _text(entry, "id", "recording")
    _require(bool(ID_PATTERN.fullmatch(rid)), rid, "invalid id")
    path = (root / _text(entry, "file", rid)).resolve()
    _require(path.is_relative_to(root), rid, "file must be inside the dataset directory")
    _require(path.is_file(), rid, f"missing file {entry['file']}")

    categories = entry.get("categories")
    _require(isinstance(categories, list) and bool(categories), rid, "categories is required")
    _require(all(c in CATEGORIES for c in categories), rid, f"categories must be among {', '.join(CATEGORIES)}")

    metadata = entry.get("metadata")
    _require(isinstance(metadata, dict), rid, "metadata is required")
    if kind == "real":
        for name in ("performer_id", "device", "environment", "annotator"):
            _text(metadata, name, f"{rid}.metadata")
        _check_consent(entry, rid)

    actual = probe(path)
    _require(entry.get("sha256") == actual["sha256"], rid, "sha256 mismatch: the recording changed or was not registered")
    _require(entry.get("sample_rate") == actual["sample_rate"], rid, f"sample_rate should be {actual['sample_rate']}")
    duration = actual["duration_seconds"]
    _require(abs(_number(entry.get("duration_seconds"), rid, "duration_seconds") - duration) <= 0.01, rid, f"duration_seconds should be {duration}")
    _require(0.12 <= duration <= MAX_SECONDS, rid, "duration must be between 0.12 and 60 seconds")

    raw_notes = entry.get("notes")
    _require(isinstance(raw_notes, list) and bool(raw_notes), rid, "at least one reference note is required")
    notes = tuple(_note(n, f"{rid}.notes[{i}]", duration) for i, n in enumerate(raw_notes))
    _require(all(b.onset >= a.offset for a, b in zip(notes, notes[1:])), rid, "notes must be ordered and must not overlap")
    return Recording(rid, path, actual["sha256"], actual["sample_rate"], actual["channels"], duration, tuple(categories), notes, metadata)


def load_dataset(manifest: Path, expected_kind: str) -> Dataset:
    manifest = Path(manifest)
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise DatasetError(f"cannot read {manifest}: {exc}") from exc
    _require(isinstance(data, dict) and data.get("schema_version") == SCHEMA_VERSION, str(manifest), "unsupported schema_version")
    _require(data.get("kind") == expected_kind, str(manifest), f"expected a {expected_kind} dataset, found {data.get('kind')!r}")
    entries = data.get("recordings")
    _require(isinstance(entries, list), str(manifest), "recordings must be a list")
    root = manifest.parent.resolve()
    recordings = tuple(_recording(entry, root, expected_kind) for entry in entries)
    _require(len({r.id for r in recordings}) == len(recordings), str(manifest), "duplicate recording id")
    _require(len({r.sha256 for r in recordings}) == len(recordings), str(manifest), "duplicate audio file")
    return Dataset(expected_kind, str(data.get("name", manifest.parent.name)), recordings)


def coverage_warnings(dataset: Dataset) -> list[str]:
    count = len(dataset.recordings)
    warnings = []
    if not TARGET_SIZE[0] <= count <= TARGET_SIZE[1]:
        warnings.append(f"{count} recordings; the target is {TARGET_SIZE[0]}-{TARGET_SIZE[1]}")
    present = {c for r in dataset.recordings for c in r.categories}
    missing = [c for c in REQUIRED_CATEGORIES if c not in present]
    if missing:
        warnings.append(f"missing categories: {', '.join(missing)}")
    return warnings
