from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AppSetting
from app.schemas import SettingsRead, SettingsUpdate

from app.upload_limits import LimitedBodyRoute

router = APIRouter(prefix="/settings", tags=["settings"], route_class=LimitedBodyRoute)

DEFAULTS = {
    "processing_mode": "hybrid",
    "default_tempo_bpm": "120",
    "sample_rate": "44100",
}


def _load_settings(db: Session) -> dict[str, str]:
    rows = db.query(AppSetting).all()
    values = dict(DEFAULTS)
    values.update({row.key: row.value for row in rows})
    return values


@router.get("", response_model=SettingsRead)
def get_settings(db: Session = Depends(get_db)) -> SettingsRead:
    values = _load_settings(db)
    return SettingsRead(
        processing_mode=values["processing_mode"],
        default_tempo_bpm=int(values["default_tempo_bpm"]),
        sample_rate=int(values["sample_rate"]),
    )


@router.patch("", response_model=SettingsRead)
def update_settings(payload: SettingsUpdate, db: Session = Depends(get_db)) -> SettingsRead:
    updates = payload.model_dump(exclude_none=True)
    for key, value in updates.items():
        row = db.get(AppSetting, key)
        if row is None:
            db.add(AppSetting(key=key, value=str(value)))
        else:
            row.value = str(value)
    db.commit()
    return get_settings(db)
