import pytest
from fastapi.testclient import TestClient

from app.main import app

pytestmark = pytest.mark.db

client = TestClient(app)
BASE = "/api/v1/projects"
DEFAULT_NAMES = ["Lead", "Bass", "Drums", "Vocal / Hum"]


def test_new_project_creates_default_tracks_and_empty_session() -> None:
    created = client.post(BASE, json={"name": "Fresh", "tempo_bpm": 120})
    assert created.status_code == 201
    body = created.json()
    assert [track["name"] for track in body["tracks"]] == DEFAULT_NAMES
    assert body["has_session"] is True
    assert [track["name"] for track in body["session"]["tracks"]] == DEFAULT_NAMES
    assert body["session"]["notesByTrack"] == {}
    assert body["session"]["tempoBpm"] == 120
    assert body["tempo_bpm"] == 120


def test_create_uses_saved_default_tempo_when_omitted() -> None:
    client.patch("/api/v1/settings", json={"default_tempo_bpm": 90})
    created = client.post(BASE, json={"name": "From settings"})
    assert created.status_code == 201
    body = created.json()
    assert body["tempo_bpm"] == 90
    assert body["session"]["tempoBpm"] == 90


def test_create_falls_back_to_120_when_no_setting_exists() -> None:
    created = client.post(BASE, json={"name": "Fallback"})
    assert created.status_code == 201
    assert created.json()["tempo_bpm"] == 120
    assert client.get("/api/v1/settings").json()["default_tempo_bpm"] == 120


def test_explicit_tempo_is_kept_and_existing_project_is_unchanged() -> None:
    first = client.post(BASE, json={"name": "Existing", "tempo_bpm": 100}).json()
    client.patch("/api/v1/settings", json={"default_tempo_bpm": 80})
    loaded = client.get(f"{BASE}/{first['id']}").json()
    assert loaded["tempo_bpm"] == 100
    assert loaded["session"]["tempoBpm"] == 100
    second = client.post(BASE, json={"name": "Later", "tempo_bpm": 100}).json()
    assert second["tempo_bpm"] == 100


def test_opening_created_project_does_not_duplicate_tracks() -> None:
    created = client.post(BASE, json={"name": "Open twice", "tempo_bpm": 120}).json()
    first = client.get(f"{BASE}/{created['id']}").json()
    second = client.get(f"{BASE}/{created['id']}").json()
    assert [track["name"] for track in first["tracks"]] == DEFAULT_NAMES
    assert [track["name"] for track in second["tracks"]] == DEFAULT_NAMES
    assert len(first["session"]["tracks"]) == 4
    assert len(second["session"]["tracks"]) == 4
