import asyncio
import base64
from pathlib import Path

import time
from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response

from ..schemas import CropRequest, PreviewResponse, PrintParameters, ProjectUploadResponse
from ..services.color_engine import build_3d_preview_grid, render_preview_png, solve_cmyk_layers
from ..services.image_ingest import ImageTooLargeError, InvalidImageError, ProjectStore
from ..services.threemf_exporter import export_cmyk_3mf

router = APIRouter(prefix="/api/projects", tags=["projects"])


def _store() -> ProjectStore:
    return ProjectStore()


@router.post("", response_model=ProjectUploadResponse, status_code=201)
async def upload_project_image(file: UploadFile = File(...)):
    data = await file.read()
    try:
        meta = await asyncio.to_thread(_store().save_upload, file.filename or "image.png", data)
    except ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    except InvalidImageError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return ProjectUploadResponse(
        project_id=meta.project_id,
        filename=meta.filename,
        format=meta.format,
        width_px=meta.width_px,
        height_px=meta.height_px,
        aspect_ratio=meta.aspect_ratio,
        has_alpha=meta.has_alpha,
        original_url=f"/api/projects/{meta.project_id}/original",
    )


@router.get("/{project_id}/original")
def get_original_image(project_id: str):
    try:
        img_path = _store().get_image_path(project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    return FileResponse(str(img_path), media_type="image/png")


@router.post("/{project_id}/preview", response_model=PreviewResponse)
async def generate_preview(project_id: str, params: PrintParameters):
    def _run():
        img = _store().get_image(project_id)
        stack = solve_cmyk_layers(img, params)
        png_bytes = render_preview_png(stack)
        b64 = base64.b64encode(png_bytes).decode("ascii")
        preview_3d = build_3d_preview_grid(stack)
        return PreviewResponse(
            preview_data_url=f"data:image/png;base64,{b64}",
            snapped_base_mm=stack.snapped_base_mm,
            snapped_total_mm=stack.snapped_total_mm,
            base_layers=stack.base_layers,
            color_layers=stack.color_layers,
            total_layers=stack.total_layers,
            grid_w=stack.grid_w,
            grid_h=stack.grid_h,
            voxel_xy_mm=stack.voxel_xy_mm,
            active_slot_count=stack.active_slot_count,
            base_merged_with=stack.base_merged_with,
            filament_estimates=stack.filament_estimates,
            preview_3d=preview_3d,
        )

    try:
        return await asyncio.to_thread(_run)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/{project_id}/export.3mf")
async def export_project_3mf(project_id: str, params: PrintParameters):
    def _run():
        store = _store()
        meta = store.get_metadata(project_id)
        img = store.get_image(project_id)
        stack = solve_cmyk_layers(img, params)
        stem = Path(meta.filename).stem or "cmyk-print"
        safe_stem = "".join(c for c in stem if c.isalnum() or c in ("-", "_")) or "cmyk-print"
        archive_bytes = export_cmyk_3mf(stack, title=safe_stem)
        return safe_stem, archive_bytes

    try:
        safe_stem, archive_bytes = await asyncio.to_thread(_run)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return Response(
        content=archive_bytes,
        media_type="application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
        headers={"Content-Disposition": f'attachment; filename="{safe_stem}-cmyk.3mf"'},
    )


@router.post("/{project_id}/crop", response_model=ProjectUploadResponse)
async def crop_project_image(project_id: str, req: CropRequest):
    try:
        meta = await asyncio.to_thread(_store().crop_image, project_id, req.x, req.y, req.w, req.h)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    return ProjectUploadResponse(
        project_id=meta.project_id,
        filename=meta.filename,
        format=meta.format,
        width_px=meta.width_px,
        height_px=meta.height_px,
        aspect_ratio=meta.aspect_ratio,
        has_alpha=meta.has_alpha,
        original_url=f"/api/projects/{meta.project_id}/original?v={int(time.time() * 1000)}",
    )


@router.post("/{project_id}/reset-crop", response_model=ProjectUploadResponse)
async def reset_project_crop(project_id: str):
    try:
        meta = await asyncio.to_thread(_store().reset_crop, project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    return ProjectUploadResponse(
        project_id=meta.project_id,
        filename=meta.filename,
        format=meta.format,
        width_px=meta.width_px,
        height_px=meta.height_px,
        aspect_ratio=meta.aspect_ratio,
        has_alpha=meta.has_alpha,
        original_url=f"/api/projects/{meta.project_id}/original?v={int(time.time() * 1000)}",
    )


@router.delete("/{project_id}")
def delete_project(project_id: str):
    if not _store().delete(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return {"deleted": project_id}
