import asyncio
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, func, inspect, select, text

from app.config import get_settings
from app.db import Base, SessionLocal, engine, init_db, ping_db
from app.identity import Owner, get_current_owner
from app.main import app
from app.models import IdempotencyKey, Project

BASE = "/api/v1/projects"
client = TestClient(app)


def _db_available() -> bool:
    try:
        ping_db()
        return True
    except Exception:
        return False


needs_db = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is required")


# ---------- streaming limits (no database needed) ----------

def _stream(method, path, chunks, content_type="multipart/form-data; boundary=XX", declared=None):
    """Drive the ASGI app directly and report how many chunks it consumed."""
    headers = [(b"content-type", content_type.encode()), (b"origin", b"http://localhost:3000")]
    if declared is not None:
        headers.append((b"content-length", str(declared).encode()))
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
             "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "", "headers": headers,
             "client": ("127.0.0.1", 1), "server": ("test", 80)}
    state = {"consumed": 0, "body": b""}
    source = iter(chunks)

    async def receive():
        chunk = next(source, None)
        if chunk is None:
            return {"type": "http.request", "body": b"", "more_body": False}
        state["consumed"] += 1
        return {"type": "http.request", "body": chunk, "more_body": True}

    async def send(message):
        if message["type"] == "http.response.start":
            state["status"] = message["status"]
            state["headers"] = dict(message["headers"])
        elif message["type"] == "http.response.body":
            state["body"] += message.get("body", b"")

    asyncio.run(app(scope, receive, send))
    return state


def _part(field, filename, megabytes):
    yield f'--XX\r\nContent-Disposition: form-data; name="{field}"; filename="{filename}"\r\nContent-Type: audio/wav\r\n\r\n'.encode()
    for _ in range(megabytes):
        yield b"\0" * (1024 * 1024)
    yield b"\r\n"


TAKE_PATH = f"{BASE}/{uuid.uuid4()}/takes/take-1"


def test_declared_oversize_is_rejected_without_reading():
    result = _stream("PUT", TAKE_PATH, _part("file", "a.wav", 500), declared=500 * 1024 * 1024)
    assert result["status"] == 413 and result["consumed"] == 0
    assert b"50 MB" in result["body"]
    assert result["headers"][b"access-control-allow-origin"] == b"http://localhost:3000"


def test_chunked_take_upload_stops_at_50_mb():
    result = _stream("PUT", TAKE_PATH, _part("file", "a.wav", 500))
    assert result["status"] == 413 and result["consumed"] <= 53


def test_save_as_enforces_per_file_and_total_limits_while_streaming(monkeypatch):
    result = _stream("POST", f"{BASE}/save-as", _part("files", "take-1", 150))
    assert result["status"] == 413 and result["consumed"] <= 53 and b"50 MB" in result["body"]

    monkeypatch.setattr(get_settings(), "max_save_as_bytes", 10 * 1024 * 1024)

    def parts():
        for index in range(20):
            yield from _part("files", f"take-{index}", 4)

    result = _stream("POST", f"{BASE}/save-as", parts())
    assert result["status"] == 413 and result["consumed"] <= 20 and b"Save As limit" in result["body"]


def test_json_and_analysis_bodies_are_limited_while_streaming():
    result = _stream("POST", BASE, (b" " * (1024 * 1024) for _ in range(100)), content_type="application/json")
    assert result["status"] == 413 and result["consumed"] <= 11
    result = _stream("POST", "/api/v1/audio/extract-midi", _part("file", "a.wav", 100))
    assert result["status"] == 413 and result["consumed"] <= 18


def test_malformed_multipart_is_a_client_error():
    assert _stream("PUT", TAKE_PATH, [b"junk"], content_type="multipart/form-data")["status"] == 400


# ---------- quotas, idempotency, concurrency ----------

@pytest.fixture
def owner():
    init_db()
    current = Owner(id=f"pytest-{uuid.uuid4().hex[:12]}")
    app.dependency_overrides[get_current_owner] = lambda: current
    yield current
    app.dependency_overrides.pop(get_current_owner, None)
    with SessionLocal() as db:
        db.execute(delete(IdempotencyKey).where(IdempotencyKey.owner_id == current.id))
        db.execute(delete(Project).where(Project.owner_id == current.id))
        db.commit()


def _project():
    return client.post(BASE, json={"name": "safety"}).json()


def _upload(project_id, take_id, size=1000):
    return client.put(f"{BASE}/{project_id}/takes/{take_id}", files={"file": ("a.wav", b"a" * size, "audio/wav")})


def _session(*take_ids):
    return {"version": 1, "projectId": None, "tempoBpm": 100, "notesByTrack": {},
            "tracks": [{"id": "t4", "name": "Vocal", "kind": "audio"}],
            "takes": [{"id": take_id, "trackId": "t4", "name": take_id} for take_id in take_ids]}


def _save_as(session, files=(), **extra):
    payload = {"name": "copy", "session": session, **extra}
    parts = [("payload", ("payload.json", json.dumps(payload), "application/json"))]
    parts += [("files", (take_id, b"a" * size, "audio/wav")) for take_id, size in files]
    return client.post(f"{BASE}/save-as", files=parts)


@needs_db
def test_project_quota(owner, monkeypatch):
    monkeypatch.setattr(get_settings(), "project_storage_quota_bytes", 1500)
    pid = _project()["id"]
    assert _upload(pid, "a").status_code == 200
    assert _upload(pid, "a").status_code == 200  # a repeated upload uses no extra space
    rejected = _upload(pid, "b")
    assert rejected.status_code == 507
    body = rejected.json()
    assert body["code"] == "project_quota_exceeded" and "quota exceeded" in body["error"]
    assert (body["used_bytes"], body["quota_bytes"], body["requested_bytes"]) == (1000, 1500, 1000)
    assert client.get(f"{BASE}/{pid}/storage").json()["project_used_bytes"] == 1000
    assert _save_as(_session("a", "b"), [("b", 1000)], source_project_id=pid).status_code == 507
    assert len(client.get(BASE).json()) == 1


@needs_db
def test_user_quota_holds_under_concurrent_uploads(owner, monkeypatch):
    monkeypatch.setattr(get_settings(), "user_storage_quota_bytes", 2500)
    ids = [_project()["id"] for _ in range(6)]
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(lambda pid: _upload(pid, "a"), ids))
    assert sorted(r.status_code for r in results) == [200, 200, 507, 507, 507, 507]
    assert next(r for r in results if r.status_code == 507).json()["code"] == "user_quota_exceeded"
    assert _save_as(_session("a"), [("a", 1000)]).json()["code"] == "user_quota_exceeded"


@needs_db
def test_idempotency_key_is_persisted(owner):
    key = str(uuid.uuid4())
    assert client.get(f"{BASE}/save-as/{key}").status_code == 404
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(lambda _: _save_as(_session("a"), [("a", 100)], request_id=key), range(4)))
    assert {r.status_code for r in results} == {201}
    assert {r.json()["id"] for r in results} == {key}
    assert len(client.get(BASE).json()) == 1
    assert client.get(f"{BASE}/save-as/{key}").json()["id"] == key
    assert _save_as(_session(), request_id=key).status_code == 409

    with SessionLocal() as db:
        db.execute(delete(Project).where(Project.id == uuid.UUID(key)))
        db.commit()
    assert _save_as(_session("a"), [("a", 100)], request_id=key).status_code == 410
    assert client.get(BASE).json() == []


@needs_db
def test_failed_save_as_does_not_consume_key(owner):
    key = str(uuid.uuid4())
    assert _save_as(_session("a"), request_id=key).status_code == 422
    assert _save_as(_session("a"), [("a", 10)], request_id=key).status_code == 201


@needs_db
def test_concurrent_saves_have_one_winner(owner):
    project = _project()
    url = f"{BASE}/{project['id']}"
    assert client.patch(url, json={"tempo_bpm": 90}).status_code == 428

    def save(tempo):
        return client.patch(url, json={"tempo_bpm": tempo, "expected_updated_at": project["updated_at"]}).status_code

    with ThreadPoolExecutor(5) as pool:
        assert sorted(pool.map(save, range(90, 95))) == [200, 409, 409, 409, 409]


@needs_db
def test_projects_are_scoped_to_owner(owner):
    pid = _project()["id"]
    _upload(pid, "a")
    app.dependency_overrides[get_current_owner] = lambda: Owner(id="someone-else")
    assert client.get(BASE).json() == []
    assert client.get(f"{BASE}/{pid}").status_code == 404
    assert client.get(f"{BASE}/{pid}/takes/a/audio").status_code == 404


# ---------- migrations ----------

@pytest.fixture
def scratch_db():
    name = f"hum2music_migtest_{uuid.uuid4().hex[:10]}"
    admin = create_engine(engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(text(f'CREATE DATABASE "{name}"'))
    scratch = create_engine(engine.url.set(database=name))
    try:
        yield scratch
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()


def _assert_current(target):
    with target.connect() as conn:
        assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0002"
        assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []


@needs_db
def test_migration_builds_empty_database(scratch_db):
    init_db(scratch_db)
    init_db(scratch_db)
    _assert_current(scratch_db)


@needs_db
@pytest.mark.parametrize("legacy", ["original", "pre_alembic"])
def test_migration_preserves_existing_data(scratch_db, legacy):
    pid = uuid.uuid4()
    with scratch_db.begin() as conn:
        conn.execute(text("""CREATE TABLE projects (id uuid PRIMARY KEY, name varchar(160) NOT NULL, description text,
            tempo_bpm integer NOT NULL, status varchar(32) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now())"""))
        conn.execute(text("""CREATE TABLE tracks (id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name varchar(160) NOT NULL, instrument_id varchar(64) NOT NULL, created_at timestamptz NOT NULL DEFAULT now())"""))
        conn.execute(text("CREATE TABLE app_settings (key varchar(64) PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())"))
        conn.execute(text("INSERT INTO projects (id, name, tempo_bpm, status) VALUES (:p, 'kept', 90, 'draft')"), {"p": pid})
        conn.execute(text("INSERT INTO tracks (id, project_id, name, instrument_id) VALUES (:t, :p, 'Lead', 'violin')"), {"t": uuid.uuid4(), "p": pid})
        conn.execute(text("INSERT INTO app_settings (key, value) VALUES ('sample_rate', '48000')"))
        if legacy == "pre_alembic":
            conn.execute(text("ALTER TABLE projects ADD COLUMN session_json jsonb"))
            conn.execute(text("""UPDATE projects SET session_json = '{"version": 1}'"""))
            conn.execute(text("""CREATE TABLE project_takes (project_id uuid REFERENCES projects(id) ON DELETE CASCADE, take_id varchar(128),
                track_id varchar(128) NOT NULL, name varchar(255) NOT NULL, mime_type varchar(128) NOT NULL, size_bytes integer NOT NULL,
                sha256 varchar(64) NOT NULL, meta jsonb NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (project_id, take_id))"""))
            conn.execute(text("INSERT INTO project_takes (project_id, take_id, track_id, name, mime_type, size_bytes, sha256, meta, data) "
                              "VALUES (:p, 'k', 't4', 'k.wav', 'audio/wav', 4, 'x', '{}', :d)"), {"p": pid, "d": b"RIFF"})
        before = conn.execute(text("SELECT 'projects'::regclass::oid, updated_at FROM projects")).one()

    init_db(scratch_db)
    _assert_current(scratch_db)
    with scratch_db.connect() as conn:
        row = conn.execute(text("SELECT 'projects'::regclass::oid, updated_at, name, owner_id, session_json FROM projects")).one()
        assert tuple(row[:2]) == tuple(before) and row[2:4] == ("kept", "local")
        assert conn.scalar(text("SELECT instrument_id FROM tracks")) == "violin"
        assert conn.scalar(text("SELECT value FROM app_settings")) == "48000"
        if legacy == "pre_alembic":
            assert row[4] == {"version": 1}
            assert bytes(conn.scalar(text("SELECT data FROM project_takes"))) == b"RIFF"
    assert "idempotency_keys" in inspect(scratch_db).get_table_names()


def test_migrations_contain_no_destructive_operations():
    for path in (Path(__file__).parent.parent / "migrations" / "versions").glob("*.py"):
        source = path.read_text().lower()
        for forbidden in ("drop_", "drop table", "drop column", "truncate", "delete from"):
            assert forbidden not in source, f"{path.name}: {forbidden}"
