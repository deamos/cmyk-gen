from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..database import get_db
from ..schemas import CmykRecommendationRequest, CmykRecommendationResponse
from ..services.cmyk_matcher import recommend_cmyk_set
from ..services.spoolman import (
    default_td_for_color,
    estimate_remaining_weight,
    extract_transmission_distance,
    format_spool_display_name,
    normalize_hex_color,
)
from .deps import get_spoolman_client

router = APIRouter(prefix="/api/spoolman", tags=["spoolman"])


@router.get("/health")
async def spoolman_health(db: Session = Depends(get_db)):
    client = get_spoolman_client(db)
    return await client.health_check()


@router.get("/spools")
async def list_spoolman_spools(allow_archived: bool = False, db: Session = Depends(get_db)):
    client = get_spoolman_client(db)
    if not client.configured:
        return []
    try:
        spools = await client.list_spools(allow_archived=allow_archived)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Spoolman unreachable: {exc}")

    enriched = []
    for s in spools:
        fil = s.get("filament") or {}
        init_g = float(s.get("initial_weight") or fil.get("weight") or 1000.0)
        rem_g = estimate_remaining_weight(s)
        material = fil.get("material") or "Unknown"
        color_hex = normalize_hex_color(fil.get("color_hex"))
        fallback_td = default_td_for_color(color_hex, material)
        enriched.append(
            {
                "id": int(s["id"]),
                "display_name": format_spool_display_name(s),
                "vendor": (fil.get("vendor") or {}).get("name") or "",
                "material": material,
                "color_hex": color_hex,
                "initial_weight": round(init_g, 1),
                "remaining_weight": rem_g,
                "used_weight": round(float(s.get("used_weight") or 0.0), 1),
                "density": float(fil.get("density") or 1.24),
                "diameter": float(fil.get("diameter") or 1.75),
                "transmission_distance": extract_transmission_distance(s, fallback_td=fallback_td),
                "location": s.get("location") or "",
                "archived": bool(s.get("archived")),
            }
        )
    return enriched


@router.get("/filaments")
async def list_spoolman_filaments(db: Session = Depends(get_db)):
    client = get_spoolman_client(db)
    if not client.configured:
        return []
    try:
        return await client.list_filaments()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Spoolman unreachable: {exc}")


@router.post("/recommend-cmyk", response_model=CmykRecommendationResponse)
async def recommend_cmyk(req: CmykRecommendationRequest, db: Session = Depends(get_db)):
    client = get_spoolman_client(db)
    if not client.configured:
        raise HTTPException(status_code=400, detail="Spoolman URL not configured")
    try:
        spools = await client.list_spools(allow_archived=False)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Spoolman unreachable: {exc}")
    return recommend_cmyk_set(
        spools,
        material_filter=req.material_filter,
        include_empty=req.include_empty,
    )
