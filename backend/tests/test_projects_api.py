import io
import zipfile

from fastapi.testclient import TestClient
from PIL import Image

from backend.app.main import app


def _make_png_bytes(w=16, h=12, color=(0, 180, 240)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color=color).save(buf, format="PNG")
    return buf.getvalue()


def _sample_params():
    return {
        "width_mm": 16.0,
        "height_mm": 12.0,
        "total_thickness_mm": 0.96,
        "layer_height_mm": 0.08,
        "base_thickness_mm": 0.40,
        "pixel_size_mm": 1.0,
        "dither": False,
        "filaments": {
            "cyan": {"role": "cyan", "name": "Bambu Cyan", "color_hex": "#0086D6", "transmission_distance": 3.5},
            "magenta": {"role": "magenta", "name": "Bambu Magenta", "color_hex": "#EC008C", "transmission_distance": 3.0},
            "yellow": {"role": "yellow", "name": "Bambu Yellow", "color_hex": "#F4EE2A", "transmission_distance": 6.0},
            "white": {"role": "white", "name": "Bambu White", "color_hex": "#FFFFFF", "transmission_distance": 5.0},
        },
        "base_filament": {"role": "white", "name": "Bambu White", "color_hex": "#FFFFFF", "transmission_distance": 5.0},
    }


def test_upload_preview_and_export_3mf_roundtrip():
    with TestClient(app) as client:
        up = client.post(
            "/api/projects",
            files={"file": ("sunset.png", _make_png_bytes(), "image/png")},
        )
        assert up.status_code == 201
        pid = up.json()["project_id"]

        prev = client.post(f"/api/projects/{pid}/preview", json=_sample_params())
        assert prev.status_code == 200
        body = prev.json()
        assert body["base_layers"] == 5
        assert body["preview_data_url"].startswith("data:image/png;base64,")
        assert body["preview_3d"]["grid_w"] > 0

        exp = client.post(f"/api/projects/{pid}/export.3mf", json=_sample_params())
        assert exp.status_code == 200
        assert "sunset-cmyk.3mf" in exp.headers.get("content-disposition", "")
        with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
            assert "3D/3dmodel.model" in zf.namelist()

        # Cleanup
        client.delete(f"/api/projects/{pid}")


def test_upload_invalid_file_returns_400_and_unknown_project_returns_404():
    with TestClient(app) as client:
        bad = client.post("/api/projects", files={"file": ("bad.txt", b"hello", "text/plain")})
        assert bad.status_code == 400
        missing = client.post("/api/projects/doesnotexist/preview", json=_sample_params())
        assert missing.status_code == 404
