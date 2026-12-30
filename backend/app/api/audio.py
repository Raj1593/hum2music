import logging
import os
import tempfile
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status

from app.audio.extract import AudioDecodeError, AudioValidationError, extract_midi_from_file
from app.audio.segment import SegmentedNote
from app.audio.tuning import TuningOptions, segmented_from_payload, tune_notes
from app.audio_validation import inspect_for_analysis
from app.config import get_settings
from app.schemas import (
    ExtractMidiResponse,
    ExtractedNoteRead,
    KeyEstimateRead,
    MelodyAnalysisRead,
    TuneMelodyRequest,
    TuneMelodyResponse,
    UncertainSectionRead,
)

from app.upload_limits import LimitedBodyRoute

router = APIRouter(prefix="/audio", tags=["audio"], route_class=LimitedBodyRoute)
logger = logging.getLogger(__name__)

ALLOWED_SUFFIXES = {".wav", ".wave", ".flac", ".ogg"}
ALLOWED_CONTENT_TYPES = {
    "audio/wav",
    "audio/wave",
    "audio/x-wav",
    "audio/vnd.wave",
    "audio/flac",
    "audio/ogg",
    "application/octet-stream",
    "",
}


def _note_read(note: object) -> ExtractedNoteRead:
    return ExtractedNoteRead(
        note=int(getattr(note, "note")),
        name=str(getattr(note, "name")),
        start=float(getattr(note, "start")),
        duration=float(getattr(note, "duration")),
        velocity=int(getattr(note, "velocity")),
        confidence=float(getattr(note, "confidence")),
        midi_float=float(getattr(note, "midi_float", getattr(note, "note"))),
        cents_offset=float(getattr(note, "cents_offset", 0.0)),
        uncertain=bool(getattr(note, "uncertain", False)),
        original_note=getattr(note, "original_note", None),
    )


@router.post("/extract-midi", response_model=ExtractMidiResponse)
async def extract_midi(
    file: UploadFile = File(...),
    reference_hz: float = Form(440.0),
) -> ExtractMidiResponse:
    settings = get_settings()
    filename = file.filename or "upload.wav"
    suffix = Path(filename).suffix.lower()
    content_type = (file.content_type or "").split(";")[0].strip().lower()

    if suffix and suffix not in ALLOWED_SUFFIXES and content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported audio format. Upload a WAV file.",
        )

    payload = await file.read()
    if not payload:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="The uploaded audio file is empty.")
    if len(payload) > settings.max_audio_upload_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Audio file exceeds the {settings.max_audio_upload_bytes // (1024 * 1024)} MB upload limit.",
        )
    if not 400.0 <= reference_hz <= 480.0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Reference tuning must be between 400 and 480 Hz.",
        )

    tmp_path: str | None = None
    try:
        header = inspect_for_analysis(payload, max_duration_seconds=settings.max_audio_duration_seconds)
        with tempfile.NamedTemporaryFile(delete=False, suffix=header.suffix) as handle:
            handle.write(payload)
            tmp_path = handle.name

        result = extract_midi_from_file(
            tmp_path,
            max_duration_seconds=settings.max_audio_duration_seconds,
            min_duration_seconds=settings.min_audio_duration_seconds,
            analysis_sample_rate=settings.analysis_sample_rate,
            reference_hz=reference_hz,
        )
    except AudioDecodeError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except AudioValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("extract_midi_failed", extra={"upload_name": filename, "error": str(exc)})
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Melody extraction failed.",
        ) from exc
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                logger.warning("temp_audio_cleanup_failed", extra={"path": tmp_path})

    analysis = result.analysis
    logger.info(
        "extract_midi_completed",
        extra={"upload_name": filename, "notes": len(result.notes), "duration": result.duration},
    )
    return ExtractMidiResponse(
        status=result.status,
        sample_rate=result.sample_rate,
        original_sample_rate=result.original_sample_rate,
        duration=result.duration,
        algorithm=result.algorithm,
        note_count=len(result.notes),
        notes=[_note_read(note) for note in result.notes],
        analysis=MelodyAnalysisRead(
            duration=analysis.duration,
            pitch_min_hz=analysis.pitch_min_hz,
            pitch_max_hz=analysis.pitch_max_hz,
            pitch_min_note=analysis.pitch_min_note,
            pitch_max_note=analysis.pitch_max_note,
            note_count=analysis.note_count,
            average_pitch_confidence=analysis.average_pitch_confidence,
            average_pitch_confidence_definition=analysis.average_pitch_confidence_definition,
            unvoiced_ratio=analysis.unvoiced_ratio,
            voiced_ratio=analysis.voiced_ratio,
            uncertain_note_count=analysis.uncertain_note_count,
            uncertain_sections=[
                UncertainSectionRead(start=section.start, end=section.end, reason=section.reason)
                for section in analysis.uncertain_sections
            ],
            reference_hz=analysis.reference_hz,
            processing_status=analysis.processing_status,
            algorithm=analysis.algorithm,
        ),
        reference_hz=result.reference_hz,
    )


@router.post("/tune-melody", response_model=TuneMelodyResponse)
async def tune_melody(payload: TuneMelodyRequest) -> TuneMelodyResponse:
    notes: list[SegmentedNote] = [segmented_from_payload(note.model_dump()) for note in payload.notes]
    options = TuningOptions(
        reference_hz=payload.reference_hz,
        apply_pitch_correction=payload.apply_pitch_correction,
        apply_scale_correction=payload.apply_scale_correction,
        correction_strength=payload.correction_strength,
        quantize=payload.quantize,
        quantize_resolution=payload.quantize_resolution,
        tempo_bpm=payload.tempo_bpm,
        preserve_expression=payload.preserve_expression,
        key_label=payload.key_label,
    )
    corrected, key = tune_notes(notes, options)
    applied = bool(
        payload.apply_pitch_correction
        or payload.apply_scale_correction
        or payload.quantize
        or payload.correction_strength > 0
    )
    return TuneMelodyResponse(
        original_notes=payload.notes,
        corrected_notes=[_note_read(note) for note in corrected],
        key=KeyEstimateRead(
            tonic=key.tonic,
            mode=key.mode,
            label=key.label,
            confidence=key.confidence,
            accepted=key.accepted,
        ),
        applied=applied,
        reference_hz=payload.reference_hz,
    )
