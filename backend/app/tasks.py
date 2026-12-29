import logging

from app.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(name="hum2music.ping")
def ping() -> dict[str, str]:
    """Connectivity check for the worker. No AI processing in Phase 1."""
    logger.info("celery_ping")
    return {"status": "ok", "phase": "1"}
