import hashlib
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app import quotas, take_storage
from app.config import get_settings
from app.db import get_db
from app.identity import Owner, get_current_owner
from app.models import AppSetting, IdempotencyKey, Project, ProjectTake, Track
from app.schemas import is_supported_session, ProjectCreate, ProjectRead, ProjectSave, ProjectSaveAs, ProjectTrackSave, StorageUsage, TakeRead
from app.upload_limits import LimitedBodyRoute

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/projects", tags=["projects"], route_class=LimitedBodyRoute)


def _load_project(db: Session, project_id: uuid.UUID, owner: Owner, lock: bool = False) -> Project:
    stmt = (
        select(Project)
        .options(selectinload(Project.tracks))
        .where(Project.id == project_id, Project.owner_id == owner.id)
    )
    if lock:
        stmt = stmt.with_for_update(of=Project)
    project = db.scalars(stmt).first()
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return project


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _same_updated_at(stored: datetime, expected: datetime) -> bool:
    return _as_utc(stored) == _as_utc(expected)


def _next_updated_at(stored: datetime) -> datetime:
    # Strictly increasing, so every save produces a new version.
    return max(datetime.now(timezone.utc), _as_utc(stored) + timedelta(microseconds=1))


DEFAULT_TEMPO_BPM = 120
DEFAULT_PROJECT_TRACKS = [
    ProjectTrackSave(name="Lead", instrument_id="grand-piano"),
    ProjectTrackSave(name="Bass", instrument_id="finger-bass"),
    ProjectTrackSave(name="Drums", instrument_id="drum-kit"),
    ProjectTrackSave(name="Vocal / Hum", instrument_id="grand-piano"),
]


def _default_tempo(db: Session) -> int:
    row = db.get(AppSetting, "default_tempo_bpm")
    if row is None:
        return DEFAULT_TEMPO_BPM
    try:
        tempo = int(row.value)
    except (TypeError, ValueError):
        return DEFAULT_TEMPO_BPM
    return tempo if 40 <= tempo <= 240 else DEFAULT_TEMPO_BPM


def _default_session(project_id: uuid.UUID, tempo_bpm: int) -> dict:
    return {
        "version": 1,
        "projectId": str(project_id),
        "tempoBpm": tempo_bpm,
        "looping": True,
        "masterVolume": 0.86,
        "selectedTrackId": "t1",
        "tracks": [
            {
                "id": "t1",
                "name": "Lead",
                "instrumentId": "grand-piano",
                "kind": "midi",
                "color": "#f59e0b",
                "muted": False,
                "solo": False,
                "armed": True,
                "volume": 0.9,
                "clips": [{"id": "c1", "startStep": 0, "lengthSteps": 32, "label": "MIDI clip", "kind": "midi"}],
            },
            {
                "id": "t2",
                "name": "Bass",
                "instrumentId": "finger-bass",
                "kind": "midi",
                "color": "#38bdf8",
                "muted": False,
                "solo": False,
                "armed": False,
                "volume": 0.74,
                "clips": [{"id": "c2", "startStep": 0, "lengthSteps": 32, "label": "MIDI clip", "kind": "midi"}],
            },
            {
                "id": "t3",
                "name": "Drums",
                "instrumentId": "drum-kit",
                "kind": "midi",
                "color": "#a78bfa",
                "muted": False,
                "solo": False,
                "armed": False,
                "volume": 0.9,
                "clips": [{"id": "c3", "startStep": 0, "lengthSteps": 64, "label": "Pattern", "kind": "midi"}],
            },
            {
                "id": "t4",
                "name": "Vocal / Hum",
                "instrumentId": "grand-piano",
                "kind": "audio",
                "color": "#34d399",
                "muted": False,
                "solo": False,
                "armed": False,
                "volume": 0.7,
                "clips": [],
            },
        ],
        "notesByTrack": {},
        "takes": [],
        "melody": None,
    }


def _tracks_from_session(session: dict | None) -> list[ProjectTrackSave] | None:
    if not session or not isinstance(session.get("tracks"), list):
        return None
    tracks: list[ProjectTrackSave] = []
    for item in session["tracks"]:
        if not isinstance(item, dict) or not item.get("name"):
            return None
        tracks.append(
            ProjectTrackSave(
                name=str(item["name"]),
                instrument_id=str(item.get("instrumentId") or item.get("instrument_id") or "grand-piano"),
            )
        )
    return tracks or None


def _replace_tracks(project: Project, tracks: list[ProjectTrackSave]) -> None:
    project.tracks.clear()
    for item in tracks:
        project.tracks.append(Track(name=item.name.strip(), instrument_id=item.instrument_id))


def _session_project_id(session: dict | None) -> str | None:
    if not session:
        return None
    value = session.get("projectId")
    return str(value) if value else None


def _assert_session_belongs_to_project(session: dict | None, project_id: uuid.UUID) -> None:
    session_project_id = _session_project_id(session)
    if session_project_id and session_project_id != str(project_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This save belongs to a different project. Use Save As to create a new project.",
        )


def _assert_stored_session_supported(stored: dict | None) -> None:
    if stored is not None and not is_supported_session(stored):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This project uses a session format this version of HUM2MUSIC cannot open. It was left unchanged.",
        )


@router.get("", response_model=list[ProjectRead])
def list_projects(db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)) -> list[Project]:
    stmt = (
        select(Project)
        .options(selectinload(Project.tracks))
        .where(Project.owner_id == owner.id)
        .order_by(Project.updated_at.desc())
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=ProjectRead, status_code=status.HTTP_201_CREATED)
def create_project(
    payload: ProjectCreate, db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)
) -> Project:
    tempo_bpm = payload.tempo_bpm if payload.tempo_bpm is not None else _default_tempo(db)
    project = Project(
        owner_id=owner.id,
        name=payload.name.strip(),
        description=payload.description,
        tempo_bpm=tempo_bpm,
        status="draft",
        session_json=payload.session,
    )
    db.add(project)
    db.flush()
    if payload.session:
        session = dict(payload.session)
        session["projectId"] = str(project.id)
        session["tempoBpm"] = tempo_bpm
        project.session_json = session
    else:
        project.session_json = _default_session(project.id, tempo_bpm)
    tracks = payload.tracks or _tracks_from_session(project.session_json) or list(DEFAULT_PROJECT_TRACKS)
    _replace_tracks(project, tracks)
    db.commit()
    return _load_project(db, project.id, owner)


def _request_hash(payload: ProjectSaveAs) -> str:
    body = payload.model_dump(mode="json", exclude={"request_id"})
    body["name"] = payload.name.strip()
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _completed_save_as(db: Session, record: IdempotencyKey, owner: Owner) -> Project:
    if record.project_id is None:
        raise HTTPException(status.HTTP_410_GONE, "The project created by this Save As request was deleted.")
    return _load_project(db, record.project_id, owner)


def _replayed_save_as(db: Session, payload: ProjectSaveAs, owner: Owner) -> Project | None:
    if payload.request_id is None:
        return None
    record = db.get(IdempotencyKey, (owner.id, payload.request_id))
    if record is not None:
        if record.request_hash != _request_hash(payload):
            raise HTTPException(status.HTTP_409_CONFLICT, "This Save As request was already used for different content.")
        return _completed_save_as(db, record, owner)
    # Requests completed before idempotency keys were recorded used the key as the project ID.
    existing = db.get(Project, payload.request_id)
    if existing is None:
        return None
    if existing.owner_id != owner.id or existing.name != payload.name.strip():
        raise HTTPException(status.HTTP_409_CONFLICT, "This Save As request was already used for another project.")
    return _load_project(db, existing.id, owner)


@router.get("/save-as/{request_id}", response_model=ProjectRead)
def get_save_as_result(
    request_id: uuid.UUID, db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)
) -> Project:
    """Return the project created by a Save As request, or 404 if that request has not completed."""
    record = db.get(IdempotencyKey, (owner.id, request_id))
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No completed Save As request has this ID.")
    return _completed_save_as(db, record, owner)


@router.post("/save-as", response_model=ProjectRead, status_code=status.HTTP_201_CREATED)
def save_as_project(
    payload: UploadFile = File(...),
    files: list[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
    owner: Owner = Depends(get_current_owner),
) -> Project:
    """Create a project, its session, and all of its audio in one transaction.

    Each file part is named with the take ID it belongs to in the submitted session.
    Takes without a file part are copied from `source_project_id`.
    """
    try:
        # Sent as a file part because plain form fields are capped at 1 MB.
        request = ProjectSaveAs.model_validate_json(payload.file.read())
    except ValidationError as exc:
        first = exc.errors()[0]
        field = ".".join(str(part) for part in first["loc"])
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Invalid project data ({field}): {first['msg']}") from exc

    if request.request_id is not None:
        # A concurrent retry waits here for the first attempt and then replays its result.
        db.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": f"save-as:{owner.id}:{request.request_id}"},
        )
    replayed = _replayed_save_as(db, request, owner)
    if replayed is not None:
        return replayed

    uploads: dict[str, tuple[bytes, str | None]] = {}
    project_id = request.request_id or uuid.uuid4()
    source_id = request.source_project_id
    if source_id is not None:
        source = db.get(Project, source_id)
        if source is not None and source.owner_id != owner.id:
            source_id = None

    total = sum(upload.size or 0 for upload in files)
    if total > get_settings().max_save_as_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Recordings exceed the total Save As limit.")
    uploaded_ids = {upload.filename for upload in files}
    if source_id is not None:
        referenced = take_storage.session_takes(request.session)
        total += sum(row.size_bytes for row in take_storage.list_takes(db, source_id) if row.take_id in referenced and row.take_id not in uploaded_ids)
    if total <= get_settings().max_save_as_bytes:
        quotas.enforce_quota(db, owner.id, project_id, total)

    for upload in files:
        take_id = take_storage.validate_take_id(upload.filename)
        uploads[take_id] = (take_storage.read_upload(upload), upload.content_type)

    try:
        project = Project(
            id=project_id,
            owner_id=owner.id,
            name=request.name.strip(),
            description=request.description,
            tempo_bpm=request.tempo_bpm if request.tempo_bpm is not None else _default_tempo(db),
            status="draft",
        )
        db.add(project)
        db.flush()
        project.session_json = take_storage.copy_takes_for_new_project(
            db, project_id, request.session, source_id, uploads
        )
        _replace_tracks(project, request.tracks or _tracks_from_session(request.session) or list(DEFAULT_PROJECT_TRACKS))
        if request.request_id is not None:
            db.add(IdempotencyKey(owner_id=owner.id, key=request.request_id, project_id=project_id, request_hash=_request_hash(request)))
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        if isinstance(exc, IntegrityError):
            replayed = _replayed_save_as(db, request, owner)
            if replayed is not None:
                return replayed
        logger.exception("save_as_failed", extra={"error": str(exc)})
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            "Save As failed and nothing was created. Your current session is unchanged; please retry.",
        ) from exc
    return _load_project(db, project_id, owner)


@router.get("/{project_id}", response_model=ProjectRead)
def get_project(
    project_id: uuid.UUID, db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)
) -> Project:
    return _load_project(db, project_id, owner)


@router.get("/{project_id}/storage", response_model=StorageUsage)
def get_storage_usage(
    project_id: uuid.UUID, db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)
) -> StorageUsage:
    _load_project(db, project_id, owner)
    settings = get_settings()
    return StorageUsage(
        project_used_bytes=quotas.project_usage(db, project_id),
        project_quota_bytes=settings.project_storage_quota_bytes,
        user_used_bytes=quotas.owner_usage(db, owner.id),
        user_quota_bytes=settings.user_storage_quota_bytes,
        max_take_bytes=settings.max_take_bytes,
    )


@router.patch("/{project_id}", response_model=ProjectRead)
def save_project(
    project_id: uuid.UUID,
    payload: ProjectSave,
    db: Session = Depends(get_db),
    owner: Owner = Depends(get_current_owner),
) -> Project:
    project = _load_project(db, project_id, owner, lock=True)
    if payload.expected_updated_at is None:
        raise HTTPException(
            status_code=status.HTTP_428_PRECONDITION_REQUIRED,
            detail="expected_updated_at is required so that a save cannot overwrite newer changes.",
        )
    if not _same_updated_at(project.updated_at, payload.expected_updated_at):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This project was saved more recently elsewhere. Reload it or use Save As to avoid overwriting.",
        )
    _assert_session_belongs_to_project(payload.session, project.id)
    if payload.session is not None or payload.tracks is not None:
        _assert_stored_session_supported(project.session_json)

    if payload.name is not None:
        project.name = payload.name.strip()
    if payload.description is not None:
        project.description = payload.description
    if payload.tempo_bpm is not None:
        project.tempo_bpm = payload.tempo_bpm
    if payload.tracks is not None:
        _replace_tracks(project, payload.tracks)
    if payload.session is not None:
        session = dict(payload.session)
        session["projectId"] = str(project.id)
        take_storage.sync_session_takes(
            db, project.id, project.session_json, session, payload.required_take_ids, payload.prune_takes
        )
        project.session_json = session
        if payload.tempo_bpm is None and isinstance(session.get("tempoBpm"), int):
            project.tempo_bpm = session["tempoBpm"]
    project.updated_at = _next_updated_at(project.updated_at)
    db.commit()
    return _load_project(db, project.id, owner)


@router.get("/{project_id}/takes", response_model=list[TakeRead])
def list_project_takes(
    project_id: uuid.UUID, db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)
) -> list[ProjectTake]:
    _load_project(db, project_id, owner)
    return take_storage.list_takes(db, project_id)


@router.put("/{project_id}/takes/{take_id}", response_model=TakeRead)
def upload_project_take(
    project_id: uuid.UUID,
    take_id: str,
    file: UploadFile = File(...),
    meta: str = Form("{}"),
    db: Session = Depends(get_db),
    owner: Owner = Depends(get_current_owner),
) -> ProjectTake:
    """Store audio for a take. Repeating the same upload is safe; stored audio is never replaced."""
    take_storage.validate_take_id(take_id)
    try:
        metadata = json.loads(meta)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid recording metadata.") from exc
    if not isinstance(metadata, dict):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid recording metadata.")
    project = _load_project(db, project_id, owner, lock=True)
    existing = db.get(ProjectTake, (project_id, take_id))
    if existing is None:
        quotas.enforce_quota(db, owner.id, project_id, file.size or 0)
    data = take_storage.read_upload(file)
    if existing is not None:
        if existing.sha256 != hashlib.sha256(data).hexdigest():
            raise HTTPException(status.HTTP_409_CONFLICT, "Different audio is already stored for this recording.")
        return existing
    saved_meta = take_storage.session_takes(project.session_json).get(take_id) or {**metadata, "id": take_id}
    take_storage.validate_new_take(data, saved_meta)
    row = take_storage.store_take(
        db, project_id, take_id, saved_meta, data, take_storage.safe_mime_type(file.content_type, saved_meta.get("mimeType"))
    )
    db.commit()
    return row


@router.get("/{project_id}/takes/{take_id}/audio")
def download_project_take(
    project_id: uuid.UUID, take_id: str, db: Session = Depends(get_db), owner: Owner = Depends(get_current_owner)
) -> Response:
    row = db.scalars(
        select(ProjectTake)
        .join(Project, Project.id == ProjectTake.project_id)
        .where(ProjectTake.project_id == project_id, ProjectTake.take_id == take_id, Project.owner_id == owner.id)
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Recording audio not found")
    return Response(
        content=row.data,
        media_type=row.mime_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(row.name)}",
            "X-Content-Type-Options": "nosniff",
            "ETag": f'"{row.sha256}"',
            "Cache-Control": "private, no-cache",
        },
    )


@router.delete("/{project_id}/takes/{take_id}", response_model=ProjectRead)
def delete_project_take(
    project_id: uuid.UUID,
    take_id: str,
    expected_updated_at: datetime | None = None,
    db: Session = Depends(get_db),
    owner: Owner = Depends(get_current_owner),
) -> Project:
    """Delete a take's audio and its session reference together."""
    project = _load_project(db, project_id, owner, lock=True)
    _assert_stored_session_supported(project.session_json)
    if expected_updated_at is not None and not _same_updated_at(project.updated_at, expected_updated_at):
        raise HTTPException(status.HTTP_409_CONFLICT, "This project was saved more recently elsewhere.")
    row = db.get(ProjectTake, (project_id, take_id))
    referenced = take_id in take_storage.session_takes(project.session_json)
    if row is None and not referenced:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Recording not found")
    if row is not None:
        db.delete(row)
    if referenced:
        session = dict(project.session_json)
        session["takes"] = [t for t in session["takes"] if not (isinstance(t, dict) and t.get("id") == take_id)]
        project.session_json = session
        project.updated_at = _next_updated_at(project.updated_at)
    db.commit()
    return _load_project(db, project_id, owner)
