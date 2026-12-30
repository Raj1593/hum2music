"""Disposable databases and audio fixtures shared by the backend tests."""

import io
import re
import uuid
import wave
from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy.pool import NullPool

TEST_DB_PATTERN = re.compile(r"^hum2music_test_[0-9a-f]{12}$")


def new_test_db_name() -> str:
    return f"hum2music_test_{uuid.uuid4().hex[:12]}"


def assert_test_db(name: str | None) -> str:
    if not name or not TEST_DB_PATTERN.fullmatch(name):
        raise RuntimeError(f"Refusing to use database {name!r} in tests: it is not a disposable test database.")
    return name


def admin_engine(url: URL) -> Engine:
    return create_engine(url, isolation_level="AUTOCOMMIT", poolclass=NullPool, connect_args={"connect_timeout": 5})


def create_test_db(admin: Engine, name: str) -> None:
    with admin.connect() as conn:
        conn.execute(text(f'CREATE DATABASE "{assert_test_db(name)}"'))


def drop_test_db(admin: Engine, name: str) -> None:
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE IF EXISTS "{assert_test_db(name)}" WITH (FORCE)'))


@contextmanager
def disposable_db(admin: Engine) -> Iterator[Engine]:
    name = new_test_db_name()
    create_test_db(admin, name)
    target = create_engine(admin.url.set(database=name))
    try:
        yield target
    finally:
        target.dispose()
        drop_test_db(admin, name)


def wav_bytes(size: int = 1000, fill: int = 0) -> bytes:
    """A valid 8-bit mono WAV of exactly `size` bytes."""
    frames = size - 44
    assert frames > 0
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(1)
        out.setframerate(8000)
        out.writeframes(bytes([fill]) * frames)
    data = buffer.getvalue()
    assert len(data) == size
    return data
