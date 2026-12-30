import json
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select

from app import take_storage
from app.api import projects as projects_api
from app.db import SessionLocal, init_db, ping_db
from app.main import app
from app.models import Project, ProjectTake


def _db_available() -> bool:
    try:
        ping_db()
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is required for take storage tests")

client = TestClient(app)
BASE = "/api/v1/projects"
AUDIO = b"RIFF" + bytes(range(256)) * 8


@pytest.fixture
def name():
    init_db()
    prefix = f"pytest-takes-{uuid.uuid4().hex[:8]}"
    yield prefix
    with SessionLocal() as db:
        db.execute(delete(Project).where(Project.name.like(f"{prefix}%")))
        db.commit()


def _take(take_id="take-1", track_id="t4"):
    return {
        "id": take_id,
        "sessionKey": "untitled",
        "trackId": track_id,
        "name": f"{take_id}.wav",
        "source": "microphone",
        "mimeType": "audio/wav",
        "duration": 1.5,
        "sampleRate": 48000,
        "startStep": 4,
        "createdAt": "2026-12-30T00:00:00Z",
    }


def _session(*takes):
    return {
        "version": 1,
        "projectId": None,
        "tempoBpm": 100,
        "tracks": [{"id": "t1", "name": "Lead", "kind": "midi"}, {"id": "t4", "name": "Vocal / Hum", "kind": "audio"}],
        "notesByTrack": {"t1": [{"id": "n1", "pitch": 60, "startStep": 0, "durationSteps": 4, "velocity": 90}]},
        "takes": list(takes),
        "melody": {"takeId": takes[0]["id"]} if takes else None,
    }


def _project(name):
    return client.post(BASE, json={"name": name}).json()["id"]


def _upload(project_id, take, data=AUDIO):
    return client.put(
        f"{BASE}/{project_id}/takes/{take['id']}",
        files={"file": (take["name"], data, "audio/wav")},
        data={"meta": json.dumps(take)},
    )


def _save_as(name, session, files=(), **extra):
    payload = {"name": name, "tempo_bpm": 100, "session": session, "tracks": [{"name": "Lead"}], **extra}
    parts = [("payload", ("payload.json", json.dumps(payload), "application/json"))]
    parts += [("files", (take_id, data, "audio/wav")) for take_id, data in files]
    return client.post(f"{BASE}/save-as", files=parts)


def _patch(project_id, **body):
    body["expected_updated_at"] = client.get(f"{BASE}/{project_id}").json()["updated_at"]
    return client.patch(f"{BASE}/{project_id}", json=body)


def _counts(prefix):
    with SessionLocal() as db:
        projects = db.scalar(select(func.count()).select_from(Project).where(Project.name.like(f"{prefix}%")))
        takes = db.scalar(select(func.count()).select_from(ProjectTake))
        return projects, takes


def test_upload_download_and_delete(name):
    project_id = _project(name)
    take = _take()
    before = client.get(f"{BASE}/{project_id}").json()["updated_at"]

    uploaded = _upload(project_id, take)
    assert uploaded.status_code == 200, uploaded.text
    assert uploaded.json()["track_id"] == "t4"
    assert uploaded.json()["meta"] == take
    assert _upload(project_id, take).status_code == 200
    assert _upload(project_id, take, b"other").status_code == 409
    assert client.get(f"{BASE}/{project_id}").json()["updated_at"] == before

    moved = {**take, "startStep": 8}
    saved = _patch(project_id, session=_session(moved), required_take_ids=["take-1"])
    assert saved.status_code == 200
    listed = client.get(f"{BASE}/{project_id}/takes").json()
    assert len(listed) == 1 and listed[0]["meta"]["startStep"] == 8

    audio = client.get(f"{BASE}/{project_id}/takes/take-1/audio")
    assert audio.content == AUDIO
    assert audio.headers["content-type"] == "audio/wav"

    other = _project(f"{name}-other")
    assert client.get(f"{BASE}/{other}/takes/take-1/audio").status_code == 404

    deleted = client.delete(f"{BASE}/{project_id}/takes/take-1")
    assert deleted.status_code == 200 and deleted.json()["session"]["takes"] == []
    assert client.get(f"{BASE}/{project_id}/takes/take-1/audio").status_code == 404


def test_save_removes_deleted_audio_and_requires_uploaded_audio(name):
    project_id = _project(name)
    _upload(project_id, _take())
    _patch(project_id, session=_session(_take()))

    rejected = _patch(project_id, session=_session(_take("take-2")), required_take_ids=["take-2"])
    assert rejected.status_code == 422
    assert client.get(f"{BASE}/{project_id}/takes/take-1/audio").status_code == 200

    _patch(project_id, session=_session())
    assert client.get(f"{BASE}/{project_id}/takes").json() == []


def test_save_as_copies_audio_independently(name):
    source = _project(name)
    _upload(source, _take())
    _patch(source, session=_session(_take()))

    request_id = str(uuid.uuid4())
    args = dict(source_project_id=source, request_id=request_id)
    session = _session(_take(), _take("take-2"))
    created = _save_as(f"{name}-copy", session, [("take-2", b"second")], **args)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["id"] == request_id
    first, second = body["session"]["takes"]
    assert first["id"] != "take-1" and first["sessionKey"] == request_id
    assert first["trackId"] == "t4" and first["startStep"] == 4
    assert body["session"]["melody"]["takeId"] == first["id"]
    assert body["session"]["notesByTrack"] == session["notesByTrack"]

    assert _save_as(f"{name}-copy", session, [("take-2", b"second")], **args).json()["id"] == request_id
    assert _counts(name)[0] == 2

    client.delete(f"{BASE}/{source}/takes/take-1")
    assert client.get(f"{BASE}/{request_id}/takes/{first['id']}/audio").content == AUDIO
    assert client.get(f"{BASE}/{request_id}/takes/{second['id']}/audio").content == b"second"


def _boom(*_args, **_kwargs):
    raise RuntimeError("injected failure")


@pytest.mark.parametrize("stage", ["upload", "missing_audio", "metadata", "track_metadata", "project", "commit"])
def test_failed_save_as_leaves_nothing(name, stage, monkeypatch):
    before = _counts(name)
    session = _session(_take(), _take("take-2"))
    files = [("take-1", AUDIO), ("take-2", AUDIO)]
    project_name = name
    expected = 500

    if stage == "upload":
        files[1] = ("take-2", b"")
        expected = 422
    elif stage == "missing_audio":
        files.pop()
        expected = 422
    elif stage == "metadata":
        original = take_storage.store_take
        calls = []

        def fail_second(*args):
            calls.append(1)
            if len(calls) == 2:
                _boom()
            return original(*args)

        monkeypatch.setattr(take_storage, "store_take", fail_second)
    elif stage == "track_metadata":
        monkeypatch.setattr(projects_api, "_replace_tracks", _boom)
    elif stage == "project":
        monkeypatch.setattr(projects_api, "Project", _boom)
    elif stage == "commit":
        from sqlalchemy.orm import Session

        monkeypatch.setattr(Session, "commit", _boom)

    response = _save_as(project_name, session, files)
    monkeypatch.undo()
    assert response.status_code == expected, response.text
    assert _counts(name) == before


def test_size_limits_and_cascade(name, monkeypatch):
    from app.config import get_settings

    settings = get_settings()
    assert settings.max_take_bytes == 50 * 1024 * 1024
    project_id = _project(name)
    assert _upload(project_id, _take(), b"").status_code == 422

    monkeypatch.setattr(settings, "max_take_bytes", len(AUDIO))
    assert _upload(project_id, _take(), AUDIO + b"x").status_code == 413
    assert _upload(project_id, _take()).status_code == 200

    before = _counts(name)
    monkeypatch.setattr(settings, "max_save_as_bytes", len(AUDIO) - 1)
    assert _save_as(f"{name}-copy", _session(_take()), source_project_id=project_id).status_code == 413
    assert _save_as(f"{name}-copy", _session(_take(track_id=["t4"])), [("take-1", b"x")]).status_code == 422
    assert _counts(name) == before

    with SessionLocal() as db:
        db.execute(delete(Project).where(Project.id == uuid.UUID(project_id)))
        db.commit()
        assert db.get(ProjectTake, (uuid.UUID(project_id), "take-1")) is None
