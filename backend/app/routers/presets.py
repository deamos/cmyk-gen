from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..database import get_db
from ..schemas import CreatePresetRequest, FilamentPreset
from ..services.presets import (
    create_custom_preset,
    delete_custom_preset,
    is_builtin_preset,
    list_all_presets,
)

router = APIRouter(prefix="/api/presets", tags=["presets"])


@router.get("", response_model=list[FilamentPreset])
def list_presets(db: Session = Depends(get_db)):
    return list_all_presets(db)


@router.post("", response_model=FilamentPreset, status_code=201)
def create_preset(req: CreatePresetRequest, db: Session = Depends(get_db)):
    required = {"cyan", "magenta", "yellow"}
    missing = required - set(req.channels.keys())
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"Preset is missing required channels: {', '.join(sorted(missing))}",
        )
    return create_custom_preset(db, name=req.name, brand=req.brand, channels=req.channels)


@router.delete("/{preset_id}")
def delete_preset(preset_id: str, db: Session = Depends(get_db)):
    if is_builtin_preset(preset_id):
        raise HTTPException(status_code=400, detail="Built-in presets cannot be deleted")
    if not delete_custom_preset(db, preset_id):
        raise HTTPException(status_code=404, detail="Preset not found")
    return {"deleted": preset_id}
