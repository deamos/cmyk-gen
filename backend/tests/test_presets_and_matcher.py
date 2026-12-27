from fastapi.testclient import TestClient

from backend.app.database import init_db
from backend.app.main import app
from backend.app.services.cmyk_matcher import recommend_cmyk_set


def _make_spool(sid: int, name: str, material: str, color_hex: str, rem: float = 800.0):
    return {
        "id": sid,
        "initial_weight": 1000.0,
        "remaining_weight": rem,
        "archived": False,
        "filament": {
            "name": name,
            "material": material,
            "color_hex": color_hex,
            "density": 1.24,
            "vendor": {"name": "TestBrand"},
        },
    }


def test_builtin_presets_include_bambu_and_sunlu_with_valid_cmykw_channels(tmp_path):
    init_db(db_url=f"sqlite:///{tmp_path / 'presets.db'}")
    with TestClient(app) as client:
        resp = client.get("/api/presets")
    assert resp.status_code == 200
    presets = {p["id"]: p for p in resp.json()}
    assert "bambu-pla-basic-cmyk" in presets
    assert "sunlu-pla-cmyk" in presets
    for pid in ("bambu-pla-basic-cmyk", "sunlu-pla-cmyk"):
        ch = presets[pid]["channels"]
        for role in ("cyan", "magenta", "yellow", "white", "black"):
            assert role in ch
            assert ch[role]["transmission_distance"] > 0


def test_custom_preset_crud_lifecycle(tmp_path):
    init_db(db_url=f"sqlite:///{tmp_path / 'custom_presets.db'}")
    payload = {
        "name": "My Studio CMYK",
        "brand": "Custom",
        "channels": {
            "cyan": {"role": "cyan", "name": "C", "color_hex": "#0086D6", "transmission_distance": 3.5},
            "magenta": {"role": "magenta", "name": "M", "color_hex": "#EC008C", "transmission_distance": 3.0},
            "yellow": {"role": "yellow", "name": "Y", "color_hex": "#F4EE2A", "transmission_distance": 6.0},
            "white": {"role": "white", "name": "W", "color_hex": "#FFFFFF", "transmission_distance": 5.0},
        },
    }
    with TestClient(app) as client:
        create_resp = client.post("/api/presets", json=payload)
        assert create_resp.status_code == 201
        preset_id = create_resp.json()["id"]

        list_resp = client.get("/api/presets")
        assert any(p["id"] == preset_id for p in list_resp.json())

        builtin_del = client.delete("/api/presets/bambu-pla-basic-cmyk")
        assert builtin_del.status_code == 400

        del_resp = client.delete(f"/api/presets/{preset_id}")
        assert del_resp.status_code == 200
        assert not any(p["id"] == preset_id for p in client.get("/api/presets").json())


def test_recommend_cmyk_selects_distinct_best_spools_preferring_same_material():
    spools = [
        _make_spool(1, "Cyan PLA", "PLA", "#0086D6"),
        _make_spool(2, "Cyan ABS", "ABS", "#0086D6"),
        _make_spool(3, "Magenta PLA", "PLA", "#EC008C"),
        _make_spool(4, "Yellow PLA", "PLA", "#F4EE2A"),
        _make_spool(5, "White PLA", "PLA", "#FFFFFF"),
        _make_spool(6, "Black PLA", "PLA", "#1A1A1A"),
        _make_spool(7, "Orange PLA", "PLA", "#FF7700"),
    ]
    res = recommend_cmyk_set(spools)
    assigned_ids = [ch.spool_id for ch in res.selected.values() if ch is not None]
    assert len(assigned_ids) == 5
    assert len(set(assigned_ids)) == 5
    assert res.selected["cyan"].spool_id == 1  # Prefers PLA set consistency over ABS
    assert res.selected["magenta"].spool_id == 3
    assert res.selected["yellow"].spool_id == 4
    assert res.selected["white"].spool_id == 5
    assert res.selected["black"].spool_id == 6


def test_recommend_cmyk_handles_fewer_than_4_spools_without_duplicating():
    spools = [
        _make_spool(10, "Cyan PLA", "PLA", "#0086D6"),
        _make_spool(11, "Yellow PLA", "PLA", "#F4EE2A"),
    ]
    res = recommend_cmyk_set(spools)
    assigned = [ch.spool_id for ch in res.selected.values() if ch is not None]
    assert len(assigned) == 2
    assert len(set(assigned)) == 2
    assert len(res.warnings) >= 3
