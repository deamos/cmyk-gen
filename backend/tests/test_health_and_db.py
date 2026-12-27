from fastapi.testclient import TestClient

from backend.app.database import db_session, init_db
from backend.app.main import app
from backend.app.models import AppSetting


def test_health_endpoint_returns_ok():
    with TestClient(app) as client:
        resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "cmyk-gen"


def test_app_setting_roundtrip(tmp_path):
    init_db(db_url=f"sqlite:///{tmp_path / 'test.db'}")
    with db_session() as db:
        db.merge(AppSetting(key="spoolman_url", value="http://spoolman:7912"))
    with db_session() as db:
        row = db.get(AppSetting, "spoolman_url")
        assert row is not None and row.value == "http://spoolman:7912"
