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


def _read_settings_sync() -> tuple[str, float, float, float]:
    with db_session() as db:
        url = get_app_setting(db, "spoolman_url", settings.default_spoolman_url)
        bx = float(get_app_setting(db, "build_volume_x", "200") or 200.0)
        by = float(get_app_setting(db, "build_volume_y", "200") or 200.0)
        bz = float(get_app_setting(db, "build_volume_z", "200") or 200.0)
        return url, bx, by, bz


def _write_settings_sync(payload: SettingsUpdate) -> tuple[str, float, float, float]:
    with db_session() as db:
        if payload.spoolman_url is not None:
            set_app_setting(db, "spoolman_url", payload.spoolman_url.strip().rstrip("/"))
        if payload.build_volume_x is not None:
            set_app_setting(db, "build_volume_x", str(payload.build_volume_x))
        if payload.build_volume_y is not None:
            set_app_setting(db, "build_volume_y", str(payload.build_volume_y))
        if payload.build_volume_z is not None:
            set_app_setting(db, "build_volume_z", str(payload.build_volume_z))
        url = get_app_setting(db, "spoolman_url", settings.default_spoolman_url)
        bx = float(get_app_setting(db, "build_volume_x", "200") or 200.0)
        by = float(get_app_setting(db, "build_volume_y", "200") or 200.0)
        bz = float(get_app_setting(db, "build_volume_z", "200") or 200.0)
        return url, bx, by, bz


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
    url, bx, by, bz = await asyncio.to_thread(_read_settings_sync)
    health = await _get_cached_spoolman_health(url)
    return SettingsOut(
        spoolman_url=url,
        spoolman_connected=health["connected"],
        spoolman_version=health["version"],
        spoolman_error=health["error"],
        build_volume_x=bx,
        build_volume_y=by,
        build_volume_z=bz,
    )


@router.patch("", response_model=SettingsOut)
async def update_settings(payload: SettingsUpdate):
    url, bx, by, bz = await asyncio.to_thread(_write_settings_sync, payload)
    if payload.spoolman_url is not None:
        _health_cache.clear()
    health = await _get_cached_spoolman_health(url, force_refresh=payload.spoolman_url is not None)
    return SettingsOut(
        spoolman_url=url,
        spoolman_connected=health["connected"],
        spoolman_version=health["version"],
        spoolman_error=health["error"],
        build_volume_x=bx,
        build_volume_y=by,
        build_volume_z=bz,
    )
