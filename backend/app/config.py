import os
from pathlib import Path


class Settings:
    def __init__(self) -> None:
        self.data_dir = Path(os.getenv("DATA_DIR", "./data")).resolve()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "cmyk_gen.db"
        self.default_spoolman_url = os.getenv("SPOOLMAN_URL", "").strip().rstrip("/")
        self.max_upload_mb = int(os.getenv("MAX_UPLOAD_MB", "25"))
        self.max_grid_cells = int(os.getenv("MAX_GRID_CELLS", "160000"))
        self.port = int(os.getenv("PORT", "8080"))
        self.app_version = self._load_version()

    def _load_version(self) -> str:
        env_ver = os.getenv("APP_VERSION", "").strip()
        if env_ver:
            return env_ver
        version_file = Path(__file__).resolve().parents[2] / "version"
        if version_file.exists():
            text = version_file.read_text(encoding="utf-8").strip()
            if text:
                return text
        return "dev"


settings = Settings()
