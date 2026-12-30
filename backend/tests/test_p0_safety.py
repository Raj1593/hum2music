"""P0 checks: upload validation, test isolation, migrations and session versions."""

import io
import json
import struct
import uuid
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api import audio as audio_api
from app.audio_validation import detect_container, inspect_for_analysis
from app.config import get_settings
from app.db import SessionLocal, engine, init_db
from app.main import app
from app.models import Project, ProjectTake
from tests.support import assert_test_db, wav_bytes

client = TestClient(app)
BASE = "/api/v1/projects"
WEBM = bytes.fromhex("1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102") + bytes(64)
MP4 = struct.pack(">I", 20) + b"ftypM4A " + bytes(4) + b"isom" + bytes(64)


def _encode(seconds=0.5, rate=8000, channels=1, fmt="WAV"):
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros((int(seconds * rate), channels), dtype=np.float32), rate, format=fmt)
    return buffer.getvalue()


def _extract(data, name="hum.wav", mime="audio/wav", **form):
    return client.post("/api/v1/audio/extract-midi", files={"file": (name, data, mime)}, data=form)


@pytest.fixture
def no_decode(monkeypatch):
    def fail(*_args, **_kwargs):
        raise AssertionError("audio was decoded")

    monkeypatch.setattr(audio_api, "extract_midi_from_file", fail)


# ---------- analysis uploads ----------

@pytest.mark.parametrize("fmt", ["WAV", "FLAC", "OGG"])
def test_overlong_audio_is_rejected_before_decoding(no_decode, monkeypatch, fmt):
    monkeypatch.setattr(get_settings(), "max_audio_duration_seconds", 2.0)
    response = _extract(_encode(5, fmt=fmt))
    assert response.status_code == 400 and "too long" in response.json()["error"]


def test_compressed_audio_just_over_limit_is_rejected_before_decoding(no_decode, monkeypatch):
    monkeypatch.setattr(get_settings(), "max_audio_duration_seconds", 2.0)
    assert _extract(_encode(2.5, fmt="OGG")).status_code == 400


@pytest.mark.parametrize(
    "data",
    [b"<html>not audio</html>", b"RIFF" + bytes(64), b"RIFF\0\0\0\0WAVE" + bytes(64), WEBM, MP4],
    ids=["html", "riff-junk", "bad-wav", "webm", "mp4"],
)
def test_analysis_rejects_content_despite_wav_label(no_decode, data):
    assert _extract(data).status_code == 400


def test_analysis_rejects_excessive_channels_and_nan_reference(no_decode):
    assert _extract(_encode(channels=9)).status_code == 400
    assert _extract(_encode(), reference_hz="nan").status_code == 400


@pytest.mark.parametrize("fmt", ["WAV", "WAVEX", "FLAC", "OGG", "MP3", "AIFF", "CAF"])
def test_analysis_accepts_supported_content(fmt):
    header = inspect_for_analysis(_encode(1, rate=22050, fmt=fmt), max_duration_seconds=60)
    assert header.sample_rate == 22050 and 0.9 < header.duration < 1.2


def test_audio_at_the_duration_limit_is_accepted(monkeypatch):
    monkeypatch.setattr(get_settings(), "max_audio_duration_seconds", 1.0)
    assert _extract(_encode(1.0)).status_code == 200


# ---------- isolation and migrations ----------

@pytest.mark.parametrize("name", ["hum2music", "postgres", "", None, "hum2music_test_x"])
def test_only_disposable_databases_are_allowed(name):
    with pytest.raises(RuntimeError):
        assert_test_db(name)


@pytest.mark.db
@pytest.mark.parametrize("run", [1, 2])
def test_each_test_starts_with_an_empty_isolated_database(run):
    with engine.connect() as conn:
        assert_test_db(conn.scalar(text("SELECT current_database()")))
    assert client.get(BASE).json() == []
    assert client.get("/api/v1/settings").json()["default_tempo_bpm"] == 120
    assert client.post(BASE, json={"name": f"run {run}"}).status_code == 201
    client.patch("/api/v1/settings", json={"default_tempo_bpm": 90})


def _alembic(connection=None):
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).parent.parent / "migrations"))
    if connection is not None:
        config.attributes["connection"] = connection
    return config


def test_migrations_have_a_single_head():
    assert len(ScriptDirectory.from_config(_alembic()).get_heads()) == 1


@pytest.mark.db
def test_stepwise_migration_keeps_data_and_refuses_downgrade(scratch_db):
    with scratch_db.begin() as conn:
        command.upgrade(_alembic(conn), "0001")
        conn.execute(text("INSERT INTO projects (id, name, tempo_bpm, status) VALUES (:i, 'kept', 100, 'draft')"), {"i": uuid.uuid4()})
    init_db(scratch_db)
    with pytest.raises(RuntimeError, match="Restore a backup"):
        with scratch_db.begin() as conn:
            command.downgrade(_alembic(conn), "0001")
    with scratch_db.connect() as conn:
        assert conn.execute(text("SELECT name, owner_id FROM projects")).one() == ("kept", "local")
        assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0002"


# ---------- stored takes ----------

def _session(**extra):
    return {"version": 1, "tracks": [{"id": "t4", "name": "Vocal", "kind": "audio"}], "notesByTrack": {}, "takes": [], **extra}


def _project():
    return client.post(BASE, json={"name": "p0"}).json()


def _upload(pid, data, meta=None, take_id="k1"):
    return client.put(f"{BASE}/{pid}/takes/{take_id}", files={"file": ("k.wav", data, "audio/wav")}, data={"meta": json.dumps(meta or {})})


def test_container_detection():
    mp3 = _encode(1, rate=22050, fmt="MP3")
    assert detect_container(WEBM) == "webm"
    assert detect_container(MP4) == "mp4"
    assert detect_container(b"ID3\x04\0\0\0\0\0\x04" + bytes(4) + mp3) == "mp3"
    assert detect_container(b"ID3\x04\0\0\0\0\0\x04" + b"plain text" * 10) is None


@pytest.mark.db
@pytest.mark.parametrize("data", [wav_bytes(), WEBM, MP4], ids=["wav", "webm", "mp4"])
def test_browser_recording_formats_are_stored(data):
    assert _upload(_project()["id"], data, {"duration": 0, "sampleRate": 0, "startStep": 0}).status_code == 200


@pytest.mark.db
def test_invalid_takes_are_rejected():
    pid = _project()["id"]
    assert _upload(pid, b"not audio at all").status_code == 422
    assert _upload(pid, b"RIFF\0\0\0\0WAVE" + bytes(40)).status_code == 422
    for meta in ({"duration": -1}, {"duration": "5"}, {"sampleRate": True}, {"startStep": [1]}):
        assert _upload(pid, wav_bytes(), meta).status_code == 422
    payload = {"name": "copy", "session": _session(takes=[{"id": "k1", "trackId": "t4"}])}
    parts = [("payload", ("p.json", json.dumps(payload), "application/json")), ("files", ("k1", b"junk", "audio/wav"))]
    assert client.post(f"{BASE}/save-as", files=parts).status_code == 422
    assert client.get(f"{BASE}/{pid}/takes").json() == []


@pytest.mark.db
def test_previously_stored_audio_remains_usable():
    import hashlib

    pid = _project()["id"]
    legacy = b"legacy"
    with SessionLocal() as db:
        db.add(ProjectTake(project_id=uuid.UUID(pid), take_id="k1", track_id="t4", name="k", mime_type="audio/wav",
                           size_bytes=6, sha256=hashlib.sha256(legacy).hexdigest(), meta={}, data=legacy))
        db.commit()
    assert _upload(pid, legacy).status_code == 200
    assert client.get(f"{BASE}/{pid}/takes/k1/audio").content == legacy


# ---------- session versions ----------

@pytest.mark.db
@pytest.mark.parametrize("version", [2, 0, "1", True, None])
def test_unknown_session_versions_cannot_be_written(version):
    assert client.post(BASE, json={"name": "x", "session": _session(version=version)}).status_code == 422


@pytest.mark.db
def test_stored_unknown_session_is_not_overwritten():
    project = _project()
    pid, future = project["id"], {"version": 2, "takes": [{"id": "k1"}]}
    with SessionLocal() as db:
        db.get(Project, uuid.UUID(pid)).session_json = future
        db.commit()
    current = client.get(f"{BASE}/{pid}").json()
    response = client.patch(f"{BASE}/{pid}", json={"session": _session(), "prune_takes": True, "expected_updated_at": current["updated_at"]})
    assert response.status_code == 409
    assert client.delete(f"{BASE}/{pid}/takes/k1").status_code == 409
    assert client.get(f"{BASE}/{pid}").json()["session"] == future
