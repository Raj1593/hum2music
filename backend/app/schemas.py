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


class ExtractMidiResponse(BaseModel):
    status: str
    sample_rate: int
    original_sample_rate: int
    duration: float
    algorithm: str
    note_count: int
    notes: list[ExtractedNoteRead]
