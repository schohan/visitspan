import os

from bson import ObjectId
from fastapi.testclient import TestClient

from visitspan_processing.api import app
from visitspan_processing.config import get_settings
from visitspan_processing.db import close_mongo

AUTH = {"Authorization": "Bearer test-token"}


def test_control_routes_require_the_service_token(db) -> None:
    job_id = ObjectId()
    db["processingJobs"].insert_one(
        {"_id": job_id, "status": "queued", "organizationId": ObjectId()}
    )
    with TestClient(app) as client:
        assert client.get("/health").status_code == 401
        assert client.get("/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
        health = client.get("/health", headers=AUTH)
        assert health.status_code == 200
        assert health.json() == {"ok": True}
        assert client.get(f"/internal/jobs/{job_id}").status_code == 401
        assert client.get(f"/internal/jobs/{'a' * 24}", headers=AUTH).status_code == 404
        assert client.get("/internal/jobs/not-an-id", headers=AUTH).status_code == 404
        inspected = client.get(f"/internal/jobs/{job_id}", headers=AUTH)
        assert inspected.status_code == 200
        assert inspected.json()["status"] == "queued"
        assert inspected.json()["_id"] == str(job_id)


def test_ready_reports_a_database_outage_while_the_process_stays_healthy(monkeypatch) -> None:
    monkeypatch.setenv("MONGODB_URI", "mongodb://127.0.0.1:1")
    monkeypatch.setenv("MONGODB_DB", "visitspan_processing_test")
    monkeypatch.setenv("PROCESSING_SERVICE_TOKEN", "test-token")
    os.environ["MONGODB_URI"] = "mongodb://127.0.0.1:1"
    get_settings.cache_clear()
    close_mongo()
    with TestClient(app) as client:
        assert client.get("/ready").status_code == 401
        assert client.get("/health", headers=AUTH).status_code == 200
        response = client.get("/ready", headers=AUTH)
    assert response.status_code == 503
    assert response.json()["ok"] is False
    assert response.json()["code"] == "NOT_READY"
    close_mongo()
    get_settings.cache_clear()
