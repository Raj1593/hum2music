"""Point the application at a disposable database before any app module is imported."""

import os
import sys

import pytest
from sqlalchemy import event, text
from sqlalchemy.engine import make_url

from tests.support import admin_engine, assert_test_db, create_test_db, disposable_db, drop_test_db, new_test_db_name

if "app.db" in sys.modules:
    raise RuntimeError("app.db was imported before the test database was configured.")

os.environ["SKIP_DB_INIT"] = "true"
os.environ["APP_ENV"] = "test"
os.environ["APP_NAME"] = "HUM2MUSIC"
os.environ["CORS_ORIGINS"] = "http://localhost:3000,http://127.0.0.1:3000"
os.environ.setdefault("LOG_LEVEL", "CRITICAL")

from app.config import Settings, get_settings  # noqa: E402

_configured = make_url(Settings().database_url)
_admin_url = os.environ.get("TEST_DATABASE_ADMIN_URL")
# Only CREATE/DROP of disposable databases runs here; the development database is never opened.
ADMIN_URL = make_url(_admin_url) if _admin_url else _configured.set(database="postgres")
TEST_DB = new_test_db_name()
os.environ["DATABASE_URL"] = ADMIN_URL.set(database=TEST_DB).render_as_string(hide_password=False)
get_settings.cache_clear()

from app.db import engine, init_db  # noqa: E402

if assert_test_db(engine.url.database) != TEST_DB:
    raise RuntimeError("The application engine is not bound to this run's test database.")

_admin = admin_engine(ADMIN_URL)
_unavailable: str | None = None


@event.listens_for(engine, "connect")
def _guard_connection(dbapi_connection, _record):
    with dbapi_connection.cursor() as cursor:
        cursor.execute("SELECT current_database()")
        connected = cursor.fetchone()[0]
    dbapi_connection.rollback()
    if connected != TEST_DB:
        raise RuntimeError("Tests connected to an unexpected database.")


def pytest_configure(config):
    global _unavailable
    try:
        create_test_db(_admin, TEST_DB)
    except Exception as exc:  # noqa: BLE001
        _unavailable = f"Could not create a disposable test database ({type(exc).__name__})."
        if os.environ.get("REQUIRE_TEST_DB", "").lower() in ("1", "true"):
            raise pytest.UsageError(_unavailable) from None
        return
    def teardown():
        engine.dispose()
        drop_test_db(_admin, TEST_DB)

    config.add_cleanup(teardown)
    init_db()


def pytest_report_header(config):
    return _unavailable or f"disposable test database: {TEST_DB}"


def pytest_collection_modifyitems(config, items):
    if _unavailable:
        skip = pytest.mark.skip(reason=_unavailable)
        for item in items:
            if "db" in item.keywords:
                item.add_marker(skip)


@pytest.fixture(autouse=True)
def _clean_database(request):
    yield
    if _unavailable or "db" not in request.keywords:
        return
    from app.main import app

    app.dependency_overrides.clear()
    with engine.begin() as conn:
        assert_test_db(conn.scalar(text("SELECT current_database()")))
        conn.execute(text("TRUNCATE idempotency_keys, project_takes, tracks, projects, app_settings CASCADE"))


@pytest.fixture
def scratch_db():
    with disposable_db(_admin) as target:
        yield target
