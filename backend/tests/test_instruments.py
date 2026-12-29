from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_instrument_catalog() -> None:
    response = client.get("/api/v1/instruments")
    assert response.status_code == 200
    instruments = response.json()
    assert len(instruments) >= 1
    assert instruments[0]["id"]
    assert "piano" in instruments[0]["synthesis"].lower() or "sampled" in instruments[0]["synthesis"].lower()
