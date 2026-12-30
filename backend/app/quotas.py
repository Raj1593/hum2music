"""Storage quotas for recorded audio, per project and per owner."""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Project, ProjectTake
from app.upload_limits import format_bytes


class QuotaExceeded(HTTPException):
    def __init__(self, scope: str, used: int, quota: int, requested: int):
        subject = "This project" if scope == "project" else "Your account"
        super().__init__(
            status.HTTP_507_INSUFFICIENT_STORAGE,
            f"{'Project' if scope == 'project' else 'User'} storage quota exceeded. {subject} uses "
            f"{format_bytes(used)} of {format_bytes(quota)}, and this needs {format_bytes(requested)} more. "
            "Delete recordings you no longer need and try again.",
        )
        self.details = {
            "code": f"{scope}_quota_exceeded",
            "scope": scope,
            "used_bytes": used,
            "quota_bytes": quota,
            "requested_bytes": requested,
        }


def project_usage(db: Session, project_id: uuid.UUID) -> int:
    stmt = select(func.coalesce(func.sum(ProjectTake.size_bytes), 0)).where(ProjectTake.project_id == project_id)
    return int(db.scalar(stmt))


def owner_usage(db: Session, owner_id: str) -> int:
    stmt = (
        select(func.coalesce(func.sum(ProjectTake.size_bytes), 0))
        .join(Project, Project.id == ProjectTake.project_id)
        .where(Project.owner_id == owner_id)
    )
    return int(db.scalar(stmt))


def enforce_quota(db: Session, owner_id: str, project_id: uuid.UUID, requested: int) -> None:
    """Reject growth beyond a quota. The lock serializes writers for one owner until the transaction ends."""
    if requested <= 0:
        return
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": f"quota:{owner_id}"})
    settings = get_settings()
    used = project_usage(db, project_id)
    if used + requested > settings.project_storage_quota_bytes:
        raise QuotaExceeded("project", used, settings.project_storage_quota_bytes, requested)
    used = owner_usage(db, owner_id)
    if used + requested > settings.user_storage_quota_bytes:
        raise QuotaExceeded("user", used, settings.user_storage_quota_bytes, requested)
