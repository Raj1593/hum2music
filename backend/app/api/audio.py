import logging
import os
import tempfile
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile, status

from app.audio.extract import AudioDecodeError, AudioValidationError, extract_midi_from_file
from app.config import get_settings
from app.schemas import ExtractMidiResponse, ExtractedNoteRead

router = APIRouter(prefix="/audio", tags=["audio"])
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


@router.post("/extract-midi", response_model=ExtractMidiResponse)
async def extract_midi(file: UploadFile = File(...)) -> ExtractMidiResponse:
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

    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix or ".wav") as handle:
            handle.write(payload)
            tmp_path = handle.name

        result = extract_midi_from_file(
            tmp_path,
            max_duration_seconds=settings.max_audio_duration_seconds,
            min_duration_seconds=settings.min_audio_duration_seconds,
            analysis_sample_rate=settings.analysis_sample_rate,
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
        notes=[
            ExtractedNoteRead(
                note=note.note,
                name=note.name,
                start=note.start,
                duration=note.duration,
                velocity=note.velocity,
                confidence=note.confidence,
            )
            for note in result.notes
        ],
    )
