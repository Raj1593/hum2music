import logging

from fastapi import APIRouter
from redis import Redis
from sqlalchemy.exc import SQLAlchemyError

from app import __version__
from app.config import get_settings
from app.db import ping_db
from app.schemas import HealthResponse, ReadyResponse

router = APIRouter(tags=["system"])
logger = logging.getLogger(__name__)


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    settings = get_settings()
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        version=__version__,
        environment=settings.app_env,
    )


def _probe_redis(url: str) -> str:
    try:
        client = Redis.from_url(url, socket_connect_timeout=1)
        client.ping()
        return "ok"
    except Exception as exc:  # noqa: BLE001
        logger.warning("redis_probe_failed", extra={"error": str(exc)})
        return "unavailable"


@router.get("/ready", response_model=ReadyResponse)
def ready() -> ReadyResponse:
    settings = get_settings()
    database = "ok"
    try:
        ping_db()
    except SQLAlchemyError as exc:
        logger.warning("database_probe_failed", extra={"error": str(exc)})
        database = "unavailable"

    return ReadyResponse(
        status="ok" if database == "ok" else "degraded",
        database=database,
        redis=_probe_redis(settings.redis_url),
        celery_broker=_probe_redis(settings.celery_broker_url),
    )
