export type FilamentRole = "cyan" | "magenta" | "yellow" | "white" | "black" | "base";

export interface SettingsOut {
  spoolman_url: string;
  spoolman_connected: boolean;
  spoolman_version: string;
  spoolman_error: string;
  build_volume_x: number;
  build_volume_y: number;
  build_volume_z: number;
}

export interface SpoolmanSpool {
  id: number;
  display_name: string;
  vendor: string;
  material: string;
  color_hex: string;
  initial_weight: number;
  remaining_weight: number;
  used_weight: number;
  density: number;
  diameter: number;
  transmission_distance: number;
  location: string;
  archived: boolean;
}

export interface FilamentChannel {
  role: FilamentRole;
  name: string;
  vendor: string;
  material: string;
  color_hex: string;
  transmission_distance: number;
  density: number;
  spool_id?: number | null;
  remaining_weight?: number | null;
  match_score?: number | null;
}

export interface FilamentPreset {
  id: string;
  name: string;
  brand: string;
  builtin: boolean;
  channels: Record<string, FilamentChannel>;
}

export interface CmykRecommendationResponse {
  selected: Record<string, FilamentChannel | null>;
  alternatives: Record<string, FilamentChannel[]>;
  warnings: string[];
  total_spools_evaluated: number;
}

export interface PrintParameters {
  width_mm: number;
  height_mm: number;
  total_thickness_mm: number;
  layer_height_mm: number;
  base_thickness_mm: number;
  pixel_size_mm: number;
  dither: boolean;
  dither_strength: number;
  auto_contrast: boolean;
  despeckle: boolean;
  max_colors: number;
  saturation: number;
  sharpness: number;
  border_enabled: boolean;
  border_thickness_mm: number;
  border_height_mm: number;
  border_color_hex: string;
  border_radius_mm: number;
  filaments: Record<string, FilamentChannel>;
  base_filament: FilamentChannel;
}

export interface FilamentUsageEstimate {
  role: string;
  name: string;
  color_hex: string;
  volume_mm3: number;
  grams: number;
  layer_count: number;
}

export interface ProjectUploadResponse {
  project_id: string;
  filename: string;
  format: string;
  width_px: number;
  height_px: number;
  aspect_ratio: number;
  has_alpha: boolean;
  original_url: string;
}

export interface Preview3DGrid {
  grid_w: number;
  grid_h: number;
  width_mm: number;
  height_mm: number;
  snapped_base_mm: number;
  snapped_total_mm: number;
  base_layers: number;
  color_layers: number;
  total_layers: number;
  layer_height_mm: number;
  base_color_hex: string;
  border_enabled?: boolean;
  border_thickness_mm?: number;
  border_color_hex?: string;
  border_radius_mm?: number;
  side_textures?: {
    north: string;
    south: string;
    west: string;
    east: string;
  };
  heights_mm: number[][];
  colors_rgb: number[][][];
}

export interface PreviewResponse {
  preview_data_url: string;
  snapped_base_mm: number;
  snapped_total_mm: number;
  base_layers: number;
  color_layers: number;
  total_layers: number;
  grid_w: number;
  grid_h: number;
  voxel_xy_mm: number;
  active_slot_count: number;
  base_merged_with?: string | null;
  filament_estimates: FilamentUsageEstimate[];
  preview_3d: Preview3DGrid;
}
