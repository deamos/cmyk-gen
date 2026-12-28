from typing import Literal, Optional

from pydantic import BaseModel, Field


FilamentRole = Literal["cyan", "magenta", "yellow", "white", "black", "base"]


class SettingsOut(BaseModel):
    spoolman_url: str = ""
    spoolman_connected: bool = False
    spoolman_version: str = ""
    spoolman_error: str = ""
    build_volume_x: float = 200.0
    build_volume_y: float = 200.0
    build_volume_z: float = 200.0


class SettingsUpdate(BaseModel):
    spoolman_url: Optional[str] = None
    build_volume_x: Optional[float] = Field(default=None, ge=50.0, le=1000.0)
    build_volume_y: Optional[float] = Field(default=None, ge=50.0, le=1000.0)
    build_volume_z: Optional[float] = Field(default=None, ge=50.0, le=1000.0)


class FilamentChannel(BaseModel):
    role: FilamentRole
    name: str
    vendor: str = ""
    material: str = "PLA"
    color_hex: str
    transmission_distance: float = Field(default=3.5, gt=0.1, le=50.0)
    density: float = Field(default=1.24, gt=0.1, le=10.0)
    spool_id: Optional[int] = None
    remaining_weight: Optional[float] = None
    match_score: Optional[float] = None


class FilamentPreset(BaseModel):
    id: str
    name: str
    brand: str
    builtin: bool = True
    channels: dict[str, FilamentChannel]


class CreatePresetRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    brand: str = Field(default="Custom", max_length=128)
    channels: dict[str, FilamentChannel]


class CmykRecommendationRequest(BaseModel):
    material_filter: Optional[str] = None
    include_empty: bool = False


class CmykRecommendationResponse(BaseModel):
    selected: dict[str, Optional[FilamentChannel]]
    alternatives: dict[str, list[FilamentChannel]]
    warnings: list[str] = Field(default_factory=list)
    total_spools_evaluated: int = 0


class PrintParameters(BaseModel):
    width_mm: float = Field(ge=10.0, le=500.0)
    height_mm: float = Field(ge=10.0, le=500.0)
    total_thickness_mm: float = Field(default=1.04, ge=0.08, le=30.0)
    layer_height_mm: float = Field(default=0.08, ge=0.04, le=0.40)
    base_thickness_mm: float = Field(default=0.40, ge=0.0, le=10.0)
    pixel_size_mm: float = Field(default=0.40, ge=0.10, le=2.00)
    dither: bool = True
    dither_strength: float = Field(default=1.0, ge=0.0, le=1.0)
    auto_contrast: bool = False
    despeckle: bool = False
    max_colors: int = Field(default=16, ge=4, le=64)
    saturation: float = Field(default=1.1, ge=0.5, le=2.0)
    sharpness: float = Field(default=1.0, ge=0.0, le=2.5)
    border_enabled: bool = False
    border_thickness_mm: float = Field(default=2.0, ge=0.0, le=30.0)
    border_height_mm: float = Field(default=2.0, ge=0.0, le=30.0)
    border_color_hex: str = "#FFFFFF"
    border_radius_mm: float = Field(default=0.0, ge=0.0, le=50.0)
    filaments: dict[str, FilamentChannel]
    base_filament: FilamentChannel


class FilamentUsageEstimate(BaseModel):
    role: str
    name: str
    color_hex: str
    volume_mm3: float
    grams: float
    layer_count: int


class ProjectUploadResponse(BaseModel):
    project_id: str
    filename: str
    format: str
    width_px: int
    height_px: int
    aspect_ratio: float
    has_alpha: bool
    original_url: str


class CropRequest(BaseModel):
    """Normalized crop box in [0.0, 1.0] relative to the current original image."""
    x: float = Field(ge=0.0, lt=1.0)
    y: float = Field(ge=0.0, lt=1.0)
    w: float = Field(gt=0.01, le=1.0)
    h: float = Field(gt=0.01, le=1.0)


class PreviewResponse(BaseModel):
    preview_data_url: str
    snapped_base_mm: float
    snapped_total_mm: float
    base_layers: int
    color_layers: int
    total_layers: int
    grid_w: int
    grid_h: int
    voxel_xy_mm: float
    active_slot_count: int
    base_merged_with: Optional[str] = None
    filament_estimates: list[FilamentUsageEstimate]
    preview_3d: dict
