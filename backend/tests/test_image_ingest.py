import io

import numpy as np
import pytest
from PIL import Image

from backend.app.services.image_ingest import (
    ImageTooLargeError,
    InvalidImageError,
    ProjectStore,
    prepare_working_rgb,
)


def _encode(img: Image.Image, fmt: str) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


@pytest.mark.parametrize("fmt,ext", [("JPEG", "jpg"), ("PNG", "png"), ("WEBP", "webp"), ("BMP", "bmp"), ("TIFF", "tiff"), ("GIF", "gif")])
def test_accepts_jpg_png_webp_bmp_tiff_gif(tmp_path, fmt, ext):
    store = ProjectStore(base_dir=tmp_path)
    src = Image.new("RGB", (32, 24), color=(10, 120, 220))
    meta = store.save_upload(f"sample.{ext}", _encode(src, fmt))
    assert meta.width_px == 32
    assert meta.height_px == 24
    assert meta.aspect_ratio == pytest.approx(32 / 24, rel=1e-3)


def test_rejects_corrupt_bytes_and_oversized_upload(tmp_path):
    store = ProjectStore(base_dir=tmp_path)
    with pytest.raises(InvalidImageError):
        store.save_upload("bad.png", b"not-an-image-at-all")
    with pytest.raises(ImageTooLargeError):
        store.save_upload("big.png", b"x" * (2 * 1024 * 1024), max_upload_mb=1)


def test_rgba_and_palette_transparency_composite_over_base_color():
    rgba = Image.new("RGBA", (4, 4), color=(0, 0, 0, 0))
    arr_white = prepare_working_rgb(rgba, 4, 4, "#FFFFFF")
    assert arr_white[0, 0].tolist() == [255, 255, 255]

    arr_dark = prepare_working_rgb(rgba, 4, 4, "#1A1A1A")
    assert arr_dark[0, 0].tolist() == [26, 26, 26]


def test_exif_orientation_transposed_on_ingest(tmp_path):
    store = ProjectStore(base_dir=tmp_path)
    src = Image.new("RGB", (40, 20), color=(255, 0, 0))
    exif = src.getexif()
    exif[0x0112] = 6  # Rotate 90 CW
    buf = io.BytesIO()
    src.save(buf, format="JPEG", exif=exif.tobytes())
    meta = store.save_upload("rotated.jpg", buf.getvalue())
    assert meta.width_px == 20
    assert meta.height_px == 40
