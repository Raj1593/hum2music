import logging
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import __version__
from app.api import audio, health, instruments, projects, settings
from app.config import get_settings
from app.db import init_db
from app.logging import configure_logging

configure_logging()
logger = logging.getLogger(__name__)
app_settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    logger.info("startup", extra={"version": __version__, "env": app_settings.app_env})
    if app_settings.skip_db_init:
        logger.warning("database_init_skipped")
    else:
        try:
            init_db()
            logger.info("database_ready")
        except Exception as exc:  # noqa: BLE001
            logger.exception("database_init_failed", extra={"error": str(exc)})
            raise
    yield
    logger.info("shutdown")


app = FastAPI(
    title="HUM2MUSIC API",
    description="HUM2MUSIC API: projects, instruments, settings, health, and local humming-to-MIDI extraction.",
    version=__version__,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=app_settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_context(request: Request, call_next):
    request_id = request.headers.get("x-request-id", str(uuid.uuid4()))
    request.state.request_id = request_id
    response = await call_next(request)
    response.headers["x-request-id"] = request_id
    return response


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    request_id = getattr(request.state, "request_id", "-")
    logger.warning(
        "http_error",
        extra={"request_id": request_id, "status": exc.status_code, "detail": str(exc.detail)},
    )
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.detail, **getattr(exc, "details", {}), "request_id": request_id},
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    request_id = getattr(request.state, "request_id", "-")
    return JSONResponse(
        status_code=422,
        content={
            "error": "Validation failed",
            # Validator errors carry the original exception, which JSON cannot encode.
            "details": jsonable_encoder(exc.errors(), custom_encoder={Exception: str}),
            "request_id": request_id,
        },
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    request_id = getattr(request.state, "request_id", "-")
    logger.exception("unhandled_error", extra={"request_id": request_id, "error": str(exc)})
    return JSONResponse(
        status_code=500,
        content={"error": "Internal server error", "request_id": request_id},
    )


app.include_router(health.router)
app.include_router(projects.router, prefix=app_settings.api_v1_prefix)
app.include_router(instruments.router, prefix=app_settings.api_v1_prefix)
app.include_router(settings.router, prefix=app_settings.api_v1_prefix)
app.include_router(audio.router, prefix=app_settings.api_v1_prefix)
