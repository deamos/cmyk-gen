from sqlalchemy.orm import Session

from ..config import settings
from ..models import AppSetting
from ..services.spoolman import SpoolmanClient


def get_app_setting(db: Session, key: str, default: str = "") -> str:
    row = db.get(AppSetting, key)
    if row is None:
        return default
    return row.value


def set_app_setting(db: Session, key: str, value: str) -> None:
    row = db.get(AppSetting, key)
    if row is None:
        db.add(AppSetting(key=key, value=value))
    else:
        row.value = value
    db.commit()


def get_spoolman_client(db: Session) -> SpoolmanClient:
    url = get_app_setting(db, "spoolman_url", settings.default_spoolman_url)
    return SpoolmanClient(url)
