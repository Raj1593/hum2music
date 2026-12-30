import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class TrackRead(BaseModel):
    id: uuid.UUID
    name: str
    instrument_id: str
    created_at: datetime

    model_config = {"from_attributes": True}


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    tempo_bpm: int = Field(default=120, ge=40, le=240)


class ProjectRead(BaseModel):
    id: uuid.UUID
    name: str
    description: str | None
    tempo_bpm: int
    status: str
    created_at: datetime
    updated_at: datetime
    tracks: list[TrackRead] = []

    model_config = {"from_attributes": True}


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
