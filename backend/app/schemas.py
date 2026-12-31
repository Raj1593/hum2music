import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator


class TrackRead(BaseModel):
    id: uuid.UUID
    name: str
    instrument_id: str
    created_at: datetime

    model_config = {"from_attributes": True}


class ProjectTrackSave(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    instrument_id: str = Field(default="grand-piano", min_length=1, max_length=64)


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    tempo_bpm: int | None = Field(default=None, ge=40, le=240)
    tracks: list[ProjectTrackSave] | None = None
    session: dict[str, Any] | None = None

    @field_validator("session")
    @classmethod
    def validate_session(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _validate_session_payload(value)


class ProjectSave(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    tempo_bpm: int | None = Field(default=None, ge=40, le=240)
    tracks: list[ProjectTrackSave] | None = None
    session: dict[str, Any] | None = None
    expected_updated_at: datetime | None = None
    # Takes whose audio must already be stored, or the whole save is rejected.
    required_take_ids: list[str] | None = None
    # Drop stored audio that the saved session does not reference.
    prune_takes: bool = False

    @field_validator("session")
    @classmethod
    def validate_session(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _validate_session_payload(value)


class ProjectSaveAs(ProjectCreate):
    session: dict[str, Any]
    source_project_id: uuid.UUID | None = None
    # Client-chosen ID so a retry after a lost response returns the same project.
    request_id: uuid.UUID | None = None


class TakeRead(BaseModel):
    project_id: uuid.UUID
    take_id: str
    track_id: str
    name: str
    mime_type: str
    size_bytes: int
    sha256: str
    meta: dict[str, Any]
    created_at: datetime

    model_config = {"from_attributes": True}


class StorageUsage(BaseModel):
    project_used_bytes: int
    project_quota_bytes: int
    user_used_bytes: int
    user_quota_bytes: int
    max_take_bytes: int


class ProjectRead(BaseModel):
    id: uuid.UUID
    name: str
    description: str | None
    tempo_bpm: int
    status: str
    created_at: datetime
    updated_at: datetime
    tracks: list[TrackRead] = []
    session: dict[str, Any] | None = None
    has_session: bool = False

    model_config = {"from_attributes": True}


# Keep in step with SESSION_VERSION in frontend/src/lib/session-store.ts.
SUPPORTED_SESSION_VERSIONS = (1,)


def is_supported_session(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    version = value.get("version")
    return type(version) is int and version in SUPPORTED_SESSION_VERSIONS


def _validate_session_payload(value: dict[str, Any] | None) -> dict[str, Any] | None:
    if value is None:
        return None
    if not is_supported_session(value):
        raise ValueError("session.version is missing or unsupported")
    if not isinstance(value.get("tracks"), list):
        raise ValueError("session.tracks must be a list")
    if not isinstance(value.get("notesByTrack"), dict):
        raise ValueError("session.notesByTrack must be an object")
    if "takes" in value and not isinstance(value.get("takes"), list):
        raise ValueError("session.takes must be a list")
    return value


class InstrumentRead(BaseModel):
    id: str
    name: str
    family: str
    description: str
    synthesis: str


class SettingsRead(BaseModel):
    processing_mode: str
    default_tempo_bpm: int
    sample_rate: int


class SettingsUpdate(BaseModel):
    processing_mode: str | None = Field(default=None, pattern="^(local|cloud|hybrid)$")
    default_tempo_bpm: int | None = Field(default=None, ge=40, le=240)
    sample_rate: int | None = Field(default=None)


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    environment: str


class ReadyResponse(BaseModel):
    status: str
    database: str
    redis: str
    celery_broker: str


class ExtractedNoteRead(BaseModel):
    note: int = Field(ge=0, le=127)
    name: str
    start: float = Field(ge=0)
    duration: float = Field(gt=0)
    velocity: int = Field(ge=1, le=127)
    confidence: float = Field(ge=0, le=1)
    midi_float: float | None = None
    cents_offset: float | None = None
    uncertain: bool = False
    original_note: int | None = None


class UncertainSectionRead(BaseModel):
    start: float
    end: float
    reason: str


class MelodyAnalysisRead(BaseModel):
    duration: float
    pitch_min_hz: float | None = None
    pitch_max_hz: float | None = None
    pitch_min_note: str | None = None
    pitch_max_note: str | None = None
    note_count: int
    average_pitch_confidence: float | None = None
    average_pitch_confidence_definition: str
    unvoiced_ratio: float
    voiced_ratio: float
    uncertain_note_count: int
    uncertain_sections: list[UncertainSectionRead] = []
    reference_hz: float
    processing_status: str
    algorithm: str


class ExtractMidiResponse(BaseModel):
    status: str
    sample_rate: int
    original_sample_rate: int
    duration: float
    algorithm: str
    note_count: int
    notes: list[ExtractedNoteRead]
    analysis: MelodyAnalysisRead | None = None
    reference_hz: float = 440.0


class TuneMelodyRequest(BaseModel):
    notes: list[ExtractedNoteRead]
    reference_hz: float = Field(default=440.0, ge=400.0, le=480.0)
    apply_pitch_correction: bool = False
    apply_scale_correction: bool = False
    correction_strength: float = Field(default=0.0, ge=0.0, le=1.0)
    quantize: bool = False
    quantize_resolution: str = Field(default="sixteenth", pattern="^(bar|half|quarter|eighth|sixteenth|off)$")
    tempo_bpm: float = Field(default=120.0, ge=40.0, le=240.0)
    preserve_expression: bool = True
    key_label: str | None = None


class KeyEstimateRead(BaseModel):
    tonic: str | None = None
    mode: str | None = None
    label: str | None = None
    confidence: float
    accepted: bool


class TuneMelodyResponse(BaseModel):
    original_notes: list[ExtractedNoteRead]
    corrected_notes: list[ExtractedNoteRead]
    key: KeyEstimateRead
    applied: bool
    reference_hz: float
