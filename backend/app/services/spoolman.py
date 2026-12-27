import json
from typing import Any, Optional

import httpx


def normalize_hex_color(raw: Optional[str]) -> str:
    if not raw:
        return "#64748B"
    cleaned = raw.strip().lstrip("#").upper()
    if len(cleaned) == 8:
        cleaned = cleaned[:6]  # Bambu/Spoolman may include alpha RRGGBBAA
    if len(cleaned) == 6 and all(c in "0123456789ABCDEF" for c in cleaned):
        return f"#{cleaned}"
    return "#64748B"


def _parse_extra_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value) if value > 0 else None
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, (int, float)):
                return float(parsed) if parsed > 0 else None
            if isinstance(parsed, str):
                parsed = parsed.strip()
                return float(parsed) if float(parsed) > 0 else None
        except (json.JSONDecodeError, ValueError):
            try:
                num = float(raw.strip('"').strip("'"))
                return num if num > 0 else None
            except ValueError:
                return None
    return None


def extract_transmission_distance(spool: dict[str, Any], fallback_td: float = 3.5) -> float:
    """Read optional TD / transmission_distance (mm) from Spoolman spool or filament extra fields."""
    filament = spool.get("filament") or {}
    sources = [spool.get("extra") or {}, filament.get("extra") or {}]
    keys = ("td", "transmission_distance", "hueforge_td")
    for src in sources:
        for key in keys:
            if key in src:
                val = _parse_extra_float(src.get(key))
                if val is not None and 0.1 < val <= 50.0:
                    return round(val, 2)
    return round(fallback_td, 2)


def format_spool_display_name(spool: dict[str, Any]) -> str:
    filament = spool.get("filament") or {}
    vendor = (filament.get("vendor") or {}).get("name") or ""
    name = filament.get("name") or filament.get("material") or f"Spool #{spool.get('id')}"
    material = filament.get("material") or ""
    parts = [p for p in [vendor, name] if p]
    label = " ".join(parts)
    if material and material.lower() not in label.lower():
        label = f"{label} ({material})"
    return label


def estimate_remaining_weight(spool: dict[str, Any]) -> float:
    filament = spool.get("filament") or {}
    init_g = float(spool.get("initial_weight") or filament.get("weight") or 1000.0)
    if spool.get("remaining_weight") is not None:
        return round(max(0.0, float(spool["remaining_weight"])), 1)
    used_g = float(spool.get("used_weight") or 0.0)
    return round(max(0.0, init_g - used_g), 1)


def default_td_for_color(hex_color: str, material: str = "PLA") -> float:
    """Reasonable fallback Transmission Distance (mm) based on luminance when Spoolman has no TD field."""
    norm = normalize_hex_color(hex_color).lstrip("#")
    r = int(norm[0:2], 16) / 255.0
    g = int(norm[2:4], 16) / 255.0
    b = int(norm[4:6], 16) / 255.0
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    mat = (material or "").upper()
    if "MATTE" in mat:
        return round(0.8 + lum * 2.2, 2)
    if lum > 0.85:
        return 5.0
    if lum < 0.12:
        return 0.6
    return round(1.8 + lum * 3.8, 2)


class SpoolmanError(Exception):
    pass


class SpoolmanClient:
    """Read-only async REST client for Spoolman API v1."""

    def __init__(self, base_url: str, timeout: float = 10.0) -> None:
        self.base_url = base_url.strip().rstrip("/")
        self.timeout = timeout

    @property
    def configured(self) -> bool:
        return bool(self.base_url)

    def _url(self, path: str) -> str:
        return f"{self.base_url}/api/v1{path}"

    async def health_check(self) -> dict[str, Any]:
        if not self.configured:
            return {"connected": False, "version": "", "error": "Spoolman URL not configured"}
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                resp = await client.get(self._url("/info"))
                resp.raise_for_status()
                info = resp.json()
                return {
                    "connected": True,
                    "version": str(info.get("version", "unknown")),
                    "error": "",
                }
        except Exception as exc:
            return {"connected": False, "version": "", "error": str(exc)}

    async def list_spools(self, allow_archived: bool = False) -> list[dict[str, Any]]:
        if not self.configured:
            return []
        params = {"allow_archived": "true" if allow_archived else "false"}
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.get(self._url("/spool"), params=params)
            resp.raise_for_status()
            return resp.json()

    async def list_filaments(self) -> list[dict[str, Any]]:
        if not self.configured:
            return []
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.get(self._url("/filament"))
            resp.raise_for_status()
            return resp.json()
