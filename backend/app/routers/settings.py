import asyncio
import time
from typing import Any

from fastapi import APIRouter

from ..config import settings
from ..database import db_session
from ..schemas import SettingsOut, SettingsUpdate
from ..services.spoolman import SpoolmanClient
from .deps import get_app_setting, set_app_setting

router = APIRouter(prefix="/api/settings", tags=["settings"])

_HEALTH_CACHE_TTL_SEC = 10.0
_health_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def _read_settings_sync() -> str:
    with db_session() as db:
        return get_app_setting(db, "spoolman_url", settings.default_spoolman_url)


def _write_settings_sync(spoolman_url: str | None) -> str:
    with db_session() as db:
        if spoolman_url is not None:
            set_app_setting(db, "spoolman_url", spoolman_url)
        return get_app_setting(db, "spoolman_url", settings.default_spoolman_url)


async def _get_cached_spoolman_health(url: str, force_refresh: bool = False) -> dict[str, Any]:
    now = time.monotonic()
    if not force_refresh:
        cached = _health_cache.get(url)
        if cached and (now - cached[0]) < _HEALTH_CACHE_TTL_SEC:
            return cached[1]
    health = await SpoolmanClient(url, timeout=4.0).health_check()
    _health_cache[url] = (time.monotonic(), health)
    return health


@router.get("", response_model=SettingsOut)
async def get_settings():
    url = await asyncio.to_thread(_read_settings_sync)
    health = await _get_cached_spoolman_health(url)
    return SettingsOut(
        spoolman_url=url,
        spoolman_connected=health["connected"],
        spoolman_version=health["version"],
        spoolman_error=health["error"],
    )


@router.patch("", response_model=SettingsOut)
async def update_settings(payload: SettingsUpdate):
    clean_url = payload.spoolman_url.strip().rstrip("/") if payload.spoolman_url is not None else None
    url = await asyncio.to_thread(_write_settings_sync, clean_url)
    _health_cache.pop(url, None)
    health = await _get_cached_spoolman_health(url, force_refresh=True)
    return SettingsOut(
        spoolman_url=url,
        spoolman_connected=health["connected"],
        spoolman_version=health["version"],
        spoolman_error=health["error"],
    )
