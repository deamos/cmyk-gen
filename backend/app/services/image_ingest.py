import io
import json
import shutil
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError

from ..config import settings
from .spoolman import normalize_hex_color

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:
    pass

# Guard against decompression-bomb images while still permitting large high-res photos
Image.MAX_IMAGE_PIXELS = 80_000_000


class InvalidImageError(ValueError):
    pass


class ImageTooLargeError(ValueError):
    pass


@dataclass
class ImageMetadata:
    project_id: str
    filename: str
    format: str
    width_px: int
    height_px: int
    has_alpha: bool
    aspect_ratio: float


def _hex_to_rgb_u8(hex_color: str) -> tuple[int, int, int]:
    norm = normalize_hex_color(hex_color).lstrip("#")
    return (int(norm[0:2], 16), int(norm[2:4], 16), int(norm[4:6], 16))


def decode_and_validate_image(data: bytes, max_upload_mb: int | None = None) -> tuple[Image.Image, str, bool]:
    limit_mb = settings.max_upload_mb if max_upload_mb is None else max_upload_mb
    if not data:
        raise InvalidImageError("Uploaded file is empty")
    if len(data) > limit_mb * 1024 * 1024:
        raise ImageTooLargeError(f"Image exceeds maximum upload size of {limit_mb} MB")
    try:
        img = Image.open(io.BytesIO(data))
        fmt = (img.format or "UNKNOWN").upper()
        img.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise InvalidImageError(f"Unsupported or corrupted image file: {exc}") from exc

    # Normalize animated GIF/WEBP to first frame
    if getattr(img, "is_animated", False):
        img.seek(0)

    # Apply EXIF orientation tag (common on phone JPEGs)
    img = ImageOps.exif_transpose(img)

    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    rgba = img.convert("RGBA")
    return rgba, fmt, has_alpha


def prepare_working_rgb(img: Image.Image, target_w: int, target_h: int, background_hex: str) -> np.ndarray:
    """Resize image, apply subtle sharpening to preserve crisp detail, and composite transparency."""
    rgba = img.convert("RGBA")
    if rgba.size != (target_w, target_h):
        rgba = rgba.resize((target_w, target_h), Image.Resampling.LANCZOS)
    bg_rgb = _hex_to_rgb_u8(background_hex)
    bg = Image.new("RGBA", (target_w, target_h), (*bg_rgb, 255))
    composited = Image.alpha_composite(bg, rgba).convert("RGB")
    composited = composited.filter(ImageFilter.UnsharpMask(radius=1.0, percent=70, threshold=3))
    return np.asarray(composited, dtype=np.uint8)


class ProjectStore:
    """Filesystem-backed temporary store for uploaded source images and metadata."""

    def __init__(self, base_dir: Path | None = None) -> None:
        self.base_dir = (base_dir or (settings.data_dir / "projects")).resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def _project_dir(self, project_id: str) -> Path:
        safe_id = "".join(c for c in project_id if c.isalnum() or c in ("-", "_"))
        if not safe_id:
            raise FileNotFoundError("Invalid project ID")
        return self.base_dir / safe_id

    def save_upload(self, filename: str, data: bytes, max_upload_mb: int | None = None) -> ImageMetadata:
        rgba, fmt, has_alpha = decode_and_validate_image(data, max_upload_mb=max_upload_mb)
        project_id = uuid.uuid4().hex[:12]
        pdir = self._project_dir(project_id)
        pdir.mkdir(parents=True, exist_ok=True)

        rgba.save(pdir / "original.png", format="PNG")
        rgba.save(pdir / "source_full.png", format="PNG")
        width_px, height_px = rgba.size
        meta = ImageMetadata(
            project_id=project_id,
            filename=Path(filename or "image.png").name,
            format=fmt,
            width_px=width_px,
            height_px=height_px,
            has_alpha=has_alpha,
            aspect_ratio=round(width_px / max(1, height_px), 6),
        )
        (pdir / "meta.json").write_text(json.dumps(asdict(meta)), encoding="utf-8")
        return meta

    def get_metadata(self, project_id: str) -> ImageMetadata:
        meta_path = self._project_dir(project_id) / "meta.json"
        if not meta_path.exists():
            raise FileNotFoundError(f"Project {project_id} not found")
        return ImageMetadata(**json.loads(meta_path.read_text(encoding="utf-8")))

    def get_image_path(self, project_id: str) -> Path:
        img_path = self._project_dir(project_id) / "original.png"
        if not img_path.exists():
            raise FileNotFoundError(f"Project {project_id} image not found")
        return img_path

    def get_image(self, project_id: str) -> Image.Image:
        with Image.open(self.get_image_path(project_id)) as img:
            return img.convert("RGBA").copy()

    def crop_image(self, project_id: str, x: float, y: float, w: float, h: float) -> ImageMetadata:
        """Crop the current lossless original.png using normalized [0..1] coordinates."""
        pdir = self._project_dir(project_id)
        meta = self.get_metadata(project_id)
        with Image.open(pdir / "original.png") as img:
            rgba = img.convert("RGBA")
            iw, ih = rgba.size
            left = max(0, min(iw - 2, int(round(x * iw))))
            top = max(0, min(ih - 2, int(round(y * ih))))
            right = max(left + 2, min(iw, int(round((x + w) * iw))))
            bottom = max(top + 2, min(ih, int(round((y + h) * ih))))
            cropped = rgba.crop((left, top, right, bottom))
            cropped.save(pdir / "original.png", format="PNG")
            nw, nh = cropped.size
        meta.width_px = nw
        meta.height_px = nh
        meta.aspect_ratio = round(nw / max(1, nh), 6)
        (pdir / "meta.json").write_text(json.dumps(asdict(meta)), encoding="utf-8")
        return meta

    def reset_crop(self, project_id: str) -> ImageMetadata:
        """Restore the uncropped full-resolution upload."""
        pdir = self._project_dir(project_id)
        src = pdir / "source_full.png"
        if not src.exists():
            return self.get_metadata(project_id)
        meta = self.get_metadata(project_id)
        shutil.copyfile(src, pdir / "original.png")
        with Image.open(pdir / "original.png") as img:
            nw, nh = img.size
        meta.width_px = nw
        meta.height_px = nh
        meta.aspect_ratio = round(nw / max(1, nh), 6)
        (pdir / "meta.json").write_text(json.dumps(asdict(meta)), encoding="utf-8")
        return meta

    def delete(self, project_id: str) -> bool:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            return False
        shutil.rmtree(pdir, ignore_errors=True)
        return True
