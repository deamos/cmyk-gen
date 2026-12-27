import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.database import init_db
from backend.app.main import app
from backend.app.services.spoolman import (
    SpoolmanClient,
    extract_transmission_distance,
    normalize_hex_color,
)


def test_normalize_hex_color_handles_6_8_char_and_invalid():
    assert normalize_hex_color("0086d6ff") == "#0086D6"
    assert normalize_hex_color("#ec008c") == "#EC008C"
    assert normalize_hex_color(None) == "#64748B"
    assert normalize_hex_color("not-a-color") == "#64748B"


def test_extract_td_reads_json_encoded_spoolman_extra():
    assert extract_transmission_distance({"extra": {"td": "3.2"}}, fallback_td=4.0) == 3.2
    assert (
        extract_transmission_distance(
            {"filament": {"extra": {"transmission_distance": '"4.5"'}}}, fallback_td=2.0
        )
        == 4.5
    )
    assert extract_transmission_distance({"extra": {}}, fallback_td=5.1) == 5.1


def test_settings_get_and_patch_persists_url_and_reports_offline_gracefully(tmp_path, monkeypatch):
    init_db(db_url=f"sqlite:///{tmp_path / 'settings.db'}")

    async def fake_health(self):
        return {"connected": False, "version": "", "error": "connection refused"}

    monkeypatch.setattr(SpoolmanClient, "health_check", fake_health)
    with TestClient(app) as client:
        patch_resp = client.patch("/api/settings", json={"spoolman_url": "http://unreachable.local:7912/"})
        assert patch_resp.status_code == 200
        body = patch_resp.json()
        assert body["spoolman_url"] == "http://unreachable.local:7912"
        assert body["spoolman_connected"] is False

        get_resp = client.get("/api/settings")
        assert get_resp.status_code == 200
        assert get_resp.json()["spoolman_url"] == "http://unreachable.local:7912"


def test_spoolman_spools_enriches_fields_and_returns_502_when_unreachable(tmp_path, monkeypatch):
    init_db(db_url=f"sqlite:///{tmp_path / 'spools.db'}")
    sample_spools = [
        {
            "id": 7,
            "initial_weight": 1000,
            "used_weight": 250,
            "archived": False,
            "extra": {"td": "3.4"},
            "filament": {
                "name": "PLA Basic Cyan",
                "material": "PLA",
                "color_hex": "0086d6ff",
                "density": 1.24,
                "diameter": 1.75,
                "vendor": {"name": "Bambu Lab"},
            },
        }
    ]

    async def fake_list_ok(self, allow_archived=False):
        return sample_spools

    async def fake_health(self):
        return {"connected": True, "version": "0.20.2", "error": ""}

    monkeypatch.setattr(SpoolmanClient, "health_check", fake_health)
    monkeypatch.setattr(SpoolmanClient, "list_spools", fake_list_ok)

    with TestClient(app) as client:
        client.patch("/api/settings", json={"spoolman_url": "http://spoolman:7912"})
        resp = client.get("/api/spoolman/spools")
        assert resp.status_code == 200
        data = resp.json()
        assert len(data) == 1
        assert data[0]["id"] == 7
        assert data[0]["color_hex"] == "#0086D6"
        assert data[0]["remaining_weight"] == 750.0
        assert data[0]["transmission_distance"] == 3.4

        async def fake_list_fail(self, allow_archived=False):
            raise httpx.ConnectError("Connection refused")

        monkeypatch.setattr(SpoolmanClient, "list_spools", fake_list_fail)
        err_resp = client.get("/api/spoolman/spools")
        assert err_resp.status_code == 502
