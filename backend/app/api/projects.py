import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, selectinload
from sqlalchemy import select

from app.db import get_db
from app.models import Project, Track
from app.schemas import ProjectCreate, ProjectRead

router = APIRouter(prefix="/projects", tags=["projects"])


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
    )
    db.add(project)
    db.flush()
    db.add(Track(project_id=project.id, name="Track 1", instrument_id="grand-piano"))
    db.commit()
    db.refresh(project)
    db.refresh(project, attribute_names=["tracks"])
    return project


@router.get("/{project_id}", response_model=ProjectRead)
def get_project(project_id: uuid.UUID, db: Session = Depends(get_db)) -> Project:
    project = db.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return project
