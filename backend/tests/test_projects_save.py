from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.db import init_db, ping_db
from app.main import app


def _db_available() -> bool:
    try:
        ping_db()
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is required for project save tests")

client = TestClient(app)


@pytest.fixture(scope="module", autouse=True)
def _ensure_schema() -> None:
    init_db()


def _session_payload(project_id: str | None = None) -> dict:
    return {
        "version": 1,
        "projectId": project_id,
        "tempoBpm": 96,
        "looping": False,
        "masterVolume": 0.5,
        "selectedTrackId": "t1",
        "tracks": [
            {
                "id": "t1",
                "name": "Lead",
                "instrumentId": "grand-piano",
                "kind": "midi",
                "color": "#f59e0b",
                "muted": True,
                "solo": False,
                "armed": True,
                "volume": 0.8,
                "clips": [],
            },
            {
                "id": "t4",
                "name": "Vocal / Hum",
                "instrumentId": "grand-piano",
                "kind": "audio",
                "color": "#34d399",
                "muted": False,
                "solo": True,
                "armed": False,
                "volume": 0.7,
                "clips": [],
            },
        ],
        "notesByTrack": {
            "t1": [{"id": "n1", "pitch": 64, "startStep": 4, "durationSteps": 8, "velocity": 110}],
        },
        "takes": [
            {
                "id": "take-1",
                "sessionKey": project_id or "untitled",
                "trackId": "t4",
                "name": "hum.wav",
                "source": "upload",
                "mimeType": "audio/wav",
                "duration": 1.2,
                "sampleRate": 22050,
                "startStep": 0,
                "createdAt": "2026-12-30T00:00:00Z",
            }
        ],
        "melody": None,
    }


def test_save_and_reload_project_session() -> None:
    created = client.post("/api/v1/projects", json={"name": "Save Test", "tempo_bpm": 120})
    assert created.status_code == 201
    project = created.json()
    project_id = project["id"]

    saved = client.patch(
        f"/api/v1/projects/{project_id}",
        json={
            "name": "Save Test",
            "tempo_bpm": 96,
            "expected_updated_at": project["updated_at"],
            "tracks": [
                {"name": "Lead", "instrument_id": "grand-piano"},
                {"name": "Vocal / Hum", "instrument_id": "grand-piano"},
            ],
            "session": _session_payload(project_id),
        },
    )
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["tempo_bpm"] == 96
    assert body["has_session"] is True
    assert body["session"]["notesByTrack"]["t1"][0]["pitch"] == 64
    assert body["session"]["notesByTrack"]["t1"][0]["velocity"] == 110
    assert body["session"]["tracks"][0]["muted"] is True
    assert body["session"]["takes"][0]["id"] == "take-1"
    assert [track["name"] for track in body["tracks"]] == ["Lead", "Vocal / Hum"]

    loaded = client.get(f"/api/v1/projects/{project_id}")
    assert loaded.status_code == 200
    restored = loaded.json()
    assert restored["session"]["tempoBpm"] == 96
    assert restored["session"]["masterVolume"] == 0.5
    assert restored["session"]["tracks"][1]["solo"] is True
    assert restored["session"]["notesByTrack"]["t1"][0]["durationSteps"] == 8


def test_save_rejects_stale_overwrite() -> None:
    created = client.post("/api/v1/projects", json={"name": "Conflict Test", "tempo_bpm": 110})
    project = created.json()
    stale = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    response = client.patch(
        f"/api/v1/projects/{project['id']}",
        json={
            "tempo_bpm": 100,
            "expected_updated_at": stale,
            "session": _session_payload(project["id"]),
        },
    )
    assert response.status_code == 409
    loaded = client.get(f"/api/v1/projects/{project['id']}").json()
    assert loaded["tempo_bpm"] == 110
    assert loaded["session"] is None


def test_save_rejects_session_from_another_project() -> None:
    first = client.post("/api/v1/projects", json={"name": "Project A", "tempo_bpm": 120}).json()
    second = client.post("/api/v1/projects", json={"name": "Project B", "tempo_bpm": 120}).json()
    response = client.patch(
        f"/api/v1/projects/{first['id']}",
        json={
            "expected_updated_at": first["updated_at"],
            "session": _session_payload(second["id"]),
        },
    )
    assert response.status_code == 409
    loaded = client.get(f"/api/v1/projects/{first['id']}").json()
    assert loaded["session"] is None


def test_save_as_creates_independent_project() -> None:
    original = client.post("/api/v1/projects", json={"name": "Original", "tempo_bpm": 120}).json()
    client.patch(
        f"/api/v1/projects/{original['id']}",
        json={
            "expected_updated_at": original["updated_at"],
            "session": _session_payload(original["id"]),
            "tempo_bpm": 96,
        },
    )
    copied = client.post(
        "/api/v1/projects",
        json={
            "name": "Original copy",
            "tempo_bpm": 96,
            "session": _session_payload(original["id"]),
            "tracks": [{"name": "Lead", "instrument_id": "violin"}],
        },
    )
    assert copied.status_code == 201
    copy_body = copied.json()
    assert copy_body["id"] != original["id"]
    assert copy_body["session"]["projectId"] == copy_body["id"]
    original_loaded = client.get(f"/api/v1/projects/{original['id']}").json()
    assert original_loaded["name"] == "Original"
    assert original_loaded["session"]["projectId"] == original["id"]
