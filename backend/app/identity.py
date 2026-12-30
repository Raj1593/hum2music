"""Request identity.

There is no authentication yet, so every caller shares one owner. To add
authentication later, resolve the user in `get_current_owner` and scope
project queries by `Project.owner_id`.
"""

from dataclasses import dataclass

from app.config import get_settings


@dataclass(frozen=True)
class Owner:
    id: str


def get_current_owner() -> Owner:
    return Owner(id=get_settings().default_owner_id)
