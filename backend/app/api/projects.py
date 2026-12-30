import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.db import get_db
from app.models import Project, Track
from app.schemas import ProjectCreate, ProjectRead, ProjectSave, ProjectTrackSave

router = APIRouter(prefix="/projects", tags=["projects"])


def _load_project(db: Session, project_id: uuid.UUID) -> Project:
    stmt = select(Project).options(selectinload(Project.tracks)).where(Project.id == project_id)
    project = db.scalars(stmt).first()
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return project


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _same_updated_at(stored: datetime, expected: datetime) -> bool:
    return abs((_as_utc(stored) - _as_utc(expected)).total_seconds()) < 0.001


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


@router.get("", response_model=list[ProjectRead])
def list_projects(db: Session = Depends(get_db)) -> list[Project]:
    stmt = select(Project).options(selectinload(Project.tracks)).order_by(Project.updated_at.desc())
    return list(db.scalars(stmt).all())


@router.post("", response_model=ProjectRead, status_code=status.HTTP_201_CREATED)
def create_project(payload: ProjectCreate, db: Session = Depends(get_db)) -> Project:
    project = Project(
        name=payload.name.strip(),
        description=payload.description,
        tempo_bpm=payload.tempo_bpm,
        status="draft",
        session_json=payload.session,
    )
    db.add(project)
    db.flush()
    if payload.session:
        session = dict(payload.session)
        session["projectId"] = str(project.id)
        project.session_json = session
    tracks = payload.tracks or [ProjectTrackSave(name="Track 1", instrument_id="grand-piano")]
    _replace_tracks(project, tracks)
    db.commit()
    return _load_project(db, project.id)


@router.get("/{project_id}", response_model=ProjectRead)
def get_project(project_id: uuid.UUID, db: Session = Depends(get_db)) -> Project:
    return _load_project(db, project_id)


@router.patch("/{project_id}", response_model=ProjectRead)
def save_project(project_id: uuid.UUID, payload: ProjectSave, db: Session = Depends(get_db)) -> Project:
    project = _load_project(db, project_id)
    if payload.expected_updated_at is not None and not _same_updated_at(project.updated_at, payload.expected_updated_at):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This project was saved more recently elsewhere. Reload it or use Save As to avoid overwriting.",
        )
    _assert_session_belongs_to_project(payload.session, project.id)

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
        project.session_json = session
        if payload.tempo_bpm is None and isinstance(session.get("tempoBpm"), int):
            project.tempo_bpm = session["tempoBpm"]
    project.updated_at = datetime.now(timezone.utc)
    db.commit()
    return _load_project(db, project.id)
