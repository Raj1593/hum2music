"""Backend storage for recorded takes."""

import copy
import hashlib
import re
import uuid
from typing import Any

from fastapi import HTTPException, UploadFile, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.audio_validation import check_take_content, check_take_metadata
from app.config import get_settings
from app.models import ProjectTake

TAKE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
MIME_PATTERN = re.compile(r"^(audio|video)/[a-z0-9.+_-]+(\s*;\s*[a-z0-9_.\-+=\", ]+)*$", re.IGNORECASE)


def validate_take_id(take_id: Any) -> str:
    if not isinstance(take_id, str) or not TAKE_ID_PATTERN.fullmatch(take_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid take ID.")
    return take_id


def read_upload(upload: UploadFile) -> bytes:
    limit = get_settings().max_take_bytes
    data = upload.file.read(limit + 1)
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The audio file is empty.")
    if len(data) > limit:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"Recording exceeds the {limit // (1024 * 1024)} MB storage limit.",
        )
    return data


def validate_new_take(data: bytes, meta: dict) -> None:
    """Check newly uploaded audio. Audio that is already stored is never re-checked."""
    try:
        check_take_content(data)
        check_take_metadata(meta)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc


def safe_mime_type(*candidates: Any) -> str:
    for candidate in candidates:
        if isinstance(candidate, str) and len(candidate) <= 128 and MIME_PATTERN.match(candidate.strip()):
            return candidate.strip()
    return "application/octet-stream"


def session_takes(session: dict | None) -> dict[str, dict]:
    takes = (session or {}).get("takes") or []
    return {take["id"]: take for take in takes if isinstance(take, dict) and isinstance(take.get("id"), str)}


def _apply_meta(row: ProjectTake, meta: dict) -> None:
    row.meta = dict(meta)
    row.track_id = str(meta.get("trackId") or "")[:128]
    row.name = str(meta.get("name") or row.take_id)[:255]


def store_take(db: Session, project_id: uuid.UUID, take_id: str, meta: dict, data: bytes, mime_type: str) -> ProjectTake:
    row = ProjectTake(
        project_id=project_id,
        take_id=take_id,
        mime_type=mime_type,
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        data=data,
    )
    _apply_meta(row, meta)
    db.add(row)
    db.flush()
    return row


def list_takes(db: Session, project_id: uuid.UUID) -> list[ProjectTake]:
    stmt = select(ProjectTake).where(ProjectTake.project_id == project_id).order_by(ProjectTake.created_at)
    return list(db.scalars(stmt).all())


def sync_session_takes(
    db: Session,
    project_id: uuid.UUID,
    previous: dict | None,
    current: dict,
    required: list[str] | None,
    prune: bool,
) -> None:
    """Keep stored audio consistent with the session being saved, in the caller's transaction."""
    stored = {row.take_id: row for row in list_takes(db, project_id)}
    referenced = session_takes(current)

    missing = [take_id for take_id in (required or []) if take_id not in stored]
    if missing:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Audio for one or more recordings is missing on the server. Retry the save to upload it again.",
        )

    for take_id, meta in referenced.items():
        row = stored.get(take_id)
        if row is not None and row.meta != meta:
            _apply_meta(row, meta)

    removed = set(stored) - set(referenced) if prune else (set(session_takes(previous)) - set(referenced)) & set(stored)
    if removed:
        db.execute(delete(ProjectTake).where(ProjectTake.project_id == project_id, ProjectTake.take_id.in_(removed)))


def copy_takes_for_new_project(
    db: Session,
    project_id: uuid.UUID,
    session: dict,
    source_project_id: uuid.UUID | None,
    uploads: dict[str, tuple[bytes, str | None]],
) -> dict:
    """Store an independent copy of every take and return the session rewritten to the new IDs."""
    result = copy.deepcopy(session)
    result["projectId"] = str(project_id)
    takes = result.get("takes") or []
    tracks = {
        track["id"]: track
        for track in result.get("tracks", [])
        if isinstance(track, dict) and isinstance(track.get("id"), str)
    }
    limit = get_settings().max_save_as_bytes
    total = 0

    id_map: dict[str, str] = {}
    for take in takes:
        if not isinstance(take, dict):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid recording metadata.")
        old_id = validate_take_id(take.get("id"))
        label = take.get("name") or old_id
        if old_id in id_map:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f'Duplicate recording "{label}".')
        track_id = take.get("trackId")
        track = tracks.get(track_id) if isinstance(track_id, str) else None
        if track is None or track.get("kind") == "midi":
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, f'Recording "{label}" is not assigned to an audio track.'
            )

        if old_id in uploads:
            data, content_type = uploads[old_id]
            validate_new_take(data, take)
            mime_type = safe_mime_type(content_type, take.get("mimeType"))
            total += len(data)
        else:
            source = db.get(ProjectTake, (source_project_id, old_id)) if source_project_id else None
            if source is None:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    f'Cannot copy recording "{label}" because its audio is missing. '
                    "Open the project once in the browser that recorded it, or delete that recording.",
                )
            total += source.size_bytes
            if total > limit:
                raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Recordings exceed the total Save As limit.")
            data, mime_type = source.data, source.mime_type
        if total > limit:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Recordings exceed the total Save As limit.")

        new_id = f"take-{uuid.uuid4()}"
        id_map[old_id] = new_id
        take["id"] = new_id
        take["sessionKey"] = str(project_id)
        store_take(db, project_id, new_id, take, data, mime_type)

    unknown = set(uploads) - set(id_map)
    if unknown:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Uploaded audio does not match any recording.")

    melody = result.get("melody")
    if isinstance(melody, dict) and isinstance(melody.get("takeId"), str) and melody["takeId"] in id_map:
        melody["takeId"] = id_map[melody["takeId"]]
    return result
