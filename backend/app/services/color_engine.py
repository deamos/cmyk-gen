import base64
import io
import math
from dataclasses import dataclass
from typing import Optional

import numpy as np
from PIL import Image

from ..config import settings
from ..schemas import FilamentChannel, FilamentUsageEstimate, PrintParameters
from .image_ingest import prepare_working_rgb
from .spoolman import normalize_hex_color


@dataclass
class SolvedLayerStack:
    grid_w: int
    grid_h: int
    width_mm: float
    height_mm: float
    voxel_xy_mm: float
    layer_height_mm: float
    base_layers: int
    color_layers: int
    total_layers: int
    snapped_base_mm: float
    snapped_total_mm: float
    base_filament: FilamentChannel
    base_merged_with: Optional[str]
    # Ordered bottom-to-top color channels emitted on top of the base slab
    color_channels: list[FilamentChannel]
    # Shape (grid_h, grid_w, len(color_channels)), int16 layer count per pixel per channel
    layer_counts: np.ndarray
    simulated_rgb: np.ndarray
    filament_estimates: list[FilamentUsageEstimate]
    active_slot_count: int
    border_enabled: bool = False
    border_thickness_mm: float = 0.0
    border_height_mm: float = 0.0
    border_color_hex: str = "#FFFFFF"
    border_radius_mm: float = 0.0
    # True inside rounded-rect print footprint; shape (grid_h, grid_w)
    footprint_mask: Optional[np.ndarray] = None
    # True on the solid border ring; shape (grid_h, grid_w)
    border_mask: Optional[np.ndarray] = None


def _hex_to_rgb01(hex_color: str) -> np.ndarray:
    norm = normalize_hex_color(hex_color).lstrip("#")
    return np.array(
        [int(norm[0:2], 16) / 255.0, int(norm[2:4], 16) / 255.0, int(norm[4:6], 16) / 255.0],
        dtype=np.float32,
    )


def _srgb_to_linear(rgb: np.ndarray) -> np.ndarray:
    return np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4).astype(np.float32)


def _linear_to_srgb(rgb: np.ndarray) -> np.ndarray:
    clipped = np.clip(rgb, 0.0, 1.0)
    return np.where(clipped <= 0.0031308, clipped * 12.92, 1.055 * (clipped ** (1.0 / 2.4)) - 0.055).astype(np.float32)


def snap_print_stack(
    total_thickness_mm: float,
    base_thickness_mm: float,
    layer_height_mm: float,
) -> tuple[int, int, float, float]:
    """
    Snap base and total thicknesses cleanly to integer multiples of layer_height_mm.
    Always enforces at least 1 color layer on top of base_layers.
    Returns (base_layers, color_layers, snapped_base_mm, snapped_total_mm).
    """
    lh = max(0.04, min(0.40, float(layer_height_mm)))
    base_layers = max(0, int(round(max(0.0, float(base_thickness_mm)) / lh)))
    total_layers = max(base_layers + 1, int(round(max(lh, float(total_thickness_mm)) / lh)))
    color_layers = total_layers - base_layers
    snapped_base_mm = round(base_layers * lh, 4)
    snapped_total_mm = round(total_layers * lh, 4)
    return base_layers, color_layers, snapped_base_mm, snapped_total_mm


def _compute_grid_dimensions(
    width_mm: float,
    height_mm: float,
    pixel_size_mm: float,
    max_grid_cells: int,
) -> tuple[int, int, float]:
    voxel_xy = max(0.20, float(pixel_size_mm))
    grid_w = max(2, int(round(width_mm / voxel_xy)))
    grid_h = max(2, int(round(height_mm / voxel_xy)))
    if grid_w * grid_h > max_grid_cells:
        scale = math.sqrt((grid_w * grid_h) / float(max_grid_cells))
        voxel_xy *= scale
        grid_w = max(2, int(math.floor(width_mm / voxel_xy)))
        grid_h = max(2, int(math.floor(height_mm / voxel_xy)))
    return grid_w, grid_h, round(voxel_xy, 5)


def _floyd_steinberg_quantize(values: np.ndarray, max_level: int) -> np.ndarray:
    """Apply Floyd-Steinberg dithering to a 2D float32 array in [0, max_level]."""
    h, w = values.shape
    work = values.astype(np.float32, copy=True)
    out = np.zeros((h, w), dtype=np.int16)
    for y in range(h):
        for x in range(w):
            old = work[y, x]
            new = float(np.clip(round(old), 0, max_level))
            out[y, x] = int(new)
            err = old - new
            if err == 0.0:
                continue
            if x + 1 < w:
                work[y, x + 1] += err * (7.0 / 16.0)
            if y + 1 < h:
                if x > 0:
                    work[y + 1, x - 1] += err * (3.0 / 16.0)
                work[y + 1, x] += err * (5.0 / 16.0)
                if x + 1 < w:
                    work[y + 1, x + 1] += err * (1.0 / 16.0)
    return out


def _filaments_match(a: FilamentChannel, b: FilamentChannel) -> bool:
    return (
        normalize_hex_color(a.color_hex) == normalize_hex_color(b.color_hex)
        and (a.spool_id == b.spool_id or (a.spool_id is None and b.spool_id is None))
    )


def solve_cmyk_layers(
    img: Image.Image,
    params: PrintParameters,
    max_grid_cells: Optional[int] = None,
) -> SolvedLayerStack:
    """
    Ambient-lit subtractive CMYK layer solver.
    Models everyday viewing: ambient light travels through thin translucent CMYK filament layers,
    reflects off the solid base plate (base_thickness_mm + base_color), and returns to the viewer.
    """
    cap = settings.max_grid_cells if max_grid_cells is None else max_grid_cells
    base_layers, color_layers, snapped_base_mm, snapped_total_mm = snap_print_stack(
        params.total_thickness_mm, params.base_thickness_mm, params.layer_height_mm
    )
    grid_w, grid_h, voxel_xy_mm = _compute_grid_dimensions(
        params.width_mm, params.height_mm, params.pixel_size_mm, cap
    )

    rgb_u8 = prepare_working_rgb(img, grid_w, grid_h, params.base_filament.color_hex)
    rgb = rgb_u8.astype(np.float32) / 255.0

    cyan_ch = params.filaments["cyan"]
    magenta_ch = params.filaments["magenta"]
    yellow_ch = params.filaments["yellow"]
    white_ch = params.filaments.get("white")
    black_ch = params.filaments.get("black")

    # Separate sRGB into subtractive CMY (+ optional K shadow channel using gentle under-color removal)
    # Using sRGB-space separation preserves chromatic hue on midtones (e.g. olive/green frogs) instead
    # of crushing them to black before ink attenuation runs.
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    if black_ch is not None:
        k_raw = 1.0 - np.maximum(np.maximum(r, g), b)
        # Apply gentle GCR/UCR curve so midtones stay vivid and only deep shadows use heavy Black
        k_soft = np.clip((k_raw - 0.18) / 0.82, 0.0, 1.0) ** 1.65
        denom = np.maximum(1.0 - k_soft * 0.88, 0.12)
        c_raw = np.clip((1.0 - r - k_soft * 0.88) / denom, 0.0, 1.0)
        m_raw = np.clip((1.0 - g - k_soft * 0.88) / denom, 0.0, 1.0)
        y_raw = np.clip((1.0 - b - k_soft * 0.88) / denom, 0.0, 1.0)
        k_raw = k_soft
    else:
        c_raw = np.clip(1.0 - r, 0.0, 1.0)
        m_raw = np.clip(1.0 - g, 0.0, 1.0)
        y_raw = np.clip(1.0 - b, 0.0, 1.0)
        k_raw = np.zeros_like(r)

    # Order color channels bottom-to-top: Yellow -> Magenta -> Cyan -> (Black) -> (White cap)
    # Placing lightest ink (Y) near base and darker inks above mirrors crisp subtractive reflectance.
    color_channels: list[FilamentChannel] = [yellow_ch, magenta_ch, cyan_ch]
    raw_maps: list[np.ndarray] = [y_raw, m_raw, c_raw]
    if black_ch is not None:
        color_channels.append(black_ch)
        raw_maps.append(k_raw)

    # Distribute layer budget proportionally when chromatic inks are absent (e.g. deep blacks)
    num_ink = len(color_channels)
    per_ch_cap = max(1, color_layers // num_ink)

    ink_layers: list[np.ndarray] = []
    for ch, raw in zip(color_channels, raw_maps):
        # Allow black to use up to the full available budget where CMY aren't needed
        cap_for_ch = max(per_ch_cap, min(color_layers, int(math.ceil(ch.transmission_distance / max(0.04, params.layer_height_mm))))) if ch.role == "black" else per_ch_cap
        scaled = raw * float(cap_for_ch)
        if params.dither and cap_for_ch <= 12:
            quant = _floyd_steinberg_quantize(scaled, cap_for_ch)
        else:
            quant = np.clip(np.rint(scaled), 0, cap_for_ch).astype(np.int16)
        ink_layers.append(quant)

    # Enforce strict column height sum <= color_layers (trim excess starting from top ink if needed)
    col_sum = np.zeros((grid_h, grid_w), dtype=np.int16)
    for arr in ink_layers:
        col_sum += arr
    if np.any(col_sum > color_layers):
        excess = np.maximum(0, col_sum - color_layers)
        for i in range(len(ink_layers) - 1, -1, -1):
            take = np.minimum(ink_layers[i], excess)
            ink_layers[i] = ink_layers[i] - take
            excess = excess - take
            col_sum = col_sum - take

    # Optional white backing filler sits UNDER the ink layers (directly on top of base)
    # so the top surface stays flat while vivid CMYK+K inks remain exposed to ambient light.
    if white_ch is not None:
        white_layers = np.maximum(0, color_layers - col_sum).astype(np.int16)
        color_channels = [white_ch, *color_channels]
        ink_layers = [white_layers, *ink_layers]

    layer_counts = np.stack(ink_layers, axis=-1).astype(np.int16)

    # Ambient-lit subtractive optical simulation calibrated for realistic 0.08 mm FDM prints:
    # 1) White backing underneath the inks reflects ambient light even when printed over a dark base.
    # 2) CMY inks blend proportionally to their quantized coverage against their actual filament hex.
    # 3) Black ink attenuates shadows smoothly instead of collapsing midtones to pitch black.
    base_rgb_srgb = _hex_to_rgb01(params.base_filament.color_hex)
    sim_srgb = np.broadcast_to(base_rgb_srgb, (grid_h, grid_w, 3)).copy()
    lh = params.layer_height_mm

    for idx, ch in enumerate(color_channels):
        pigment_srgb = _hex_to_rgb01(ch.color_hex)
        td = max(0.2, float(ch.transmission_distance))
        thickness = layer_counts[:, :, idx].astype(np.float32) * lh
        if ch.role == "white":
            # Opaque white backing lifts dark bases rapidly (e.g. ~88%+ opaque by ~0.8 mm)
            eff_td = max(0.35, min(td * 0.25, 0.85))
            alpha = np.clip(1.0 - np.exp(-2.6 * thickness / eff_td), 0.0, 1.0)[:, :, None]
            sim_srgb = sim_srgb * (1.0 - alpha) + pigment_srgb * alpha
        elif ch.role == "black":
            # Coverage normalized against black's layer cap (preserves subtle gradients in midtones)
            max_k_layers = max(per_ch_cap, min(color_layers, int(math.ceil(td / max(0.04, lh)))))
            k_frac = np.clip(layer_counts[:, :, idx].astype(np.float32) / float(max(1, max_k_layers)), 0.0, 1.0)
            alpha = (k_frac ** 1.15)[:, :, None] * 0.92
            sim_srgb = sim_srgb * (1.0 - alpha) + (sim_srgb * pigment_srgb) * alpha
        else:
            # Subtractive CMY mixing calibrated to per-channel quantized coverage & filament pigment
            c_frac = np.clip(layer_counts[:, :, idx].astype(np.float32) / float(max(1, per_ch_cap)), 0.0, 1.0)[:, :, None]
            td_gain = float(np.clip(2.8 / math.sqrt(td), 0.72, 1.0))
            strength = np.clip(c_frac * td_gain, 0.0, 1.0)
            attenuation = (1.0 - strength) + strength * pigment_srgb
            sim_srgb = sim_srgb * attenuation

    simulated_rgb = np.clip(np.rint(sim_srgb * 255.0), 0, 255).astype(np.uint8)

    # Optional solid border & rounded outer corners
    footprint_mask: Optional[np.ndarray] = None
    border_mask: Optional[np.ndarray] = None
    border_hex = normalize_hex_color(params.border_color_hex)
    border_enabled = bool(params.border_enabled)
    border_thick = max(0.0, float(params.border_thickness_mm)) if border_enabled else 0.0
    border_height = max(0.0, float(params.border_height_mm)) if border_enabled else 0.0
    border_rad = max(0.0, float(params.border_radius_mm)) if border_enabled else 0.0

    if border_enabled and (border_thick > 0 or border_rad > 0):
        # Compute cell center coordinates in mm inside [0, grid_w*voxel] x [0, grid_h*voxel]
        total_w = grid_w * voxel_xy_mm
        total_h = grid_h * voxel_xy_mm
        xs = (np.arange(grid_w, dtype=np.float32) + 0.5) * voxel_xy_mm
        ys = (np.arange(grid_h, dtype=np.float32) + 0.5) * voxel_xy_mm
        xx, yy = np.meshgrid(xs, ys)

        # Signed distance to rounded rectangle outer boundary
        r_outer = min(border_rad, total_w * 0.49, total_h * 0.49)
        qx = np.maximum(0.0, np.abs(xx - total_w * 0.5) - (total_w * 0.5 - r_outer))
        qy = np.maximum(0.0, np.abs(yy - total_h * 0.5) - (total_h * 0.5 - r_outer))
        dist_corner = np.sqrt(qx * qx + qy * qy)
        footprint_mask = dist_corner <= r_outer + 1e-4

        if border_thick > 0:
            inner_w = max(0.0, total_w - 2.0 * border_thick)
            inner_h = max(0.0, total_h - 2.0 * border_thick)
            r_inner = max(0.0, min(r_outer - border_thick, inner_w * 0.49, inner_h * 0.49))
            iqx = np.maximum(0.0, np.abs(xx - total_w * 0.5) - (inner_w * 0.5 - r_inner))
            iqy = np.maximum(0.0, np.abs(yy - total_h * 0.5) - (inner_h * 0.5 - r_inner))
            inside_inner = (np.sqrt(iqx * iqx + iqy * iqy) <= r_inner + 1e-4) & (inner_w > 0) & (inner_h > 0)
            border_mask = footprint_mask & ~inside_inner

            # Paint solid border color on simulated RGB preview
            b_u8 = np.clip(np.rint(_hex_to_rgb01(border_hex) * 255.0), 0, 255).astype(np.uint8)
            simulated_rgb[border_mask] = b_u8
            # Zero out ink layer counts on border cells (3MF exporter fills them with border filament)
            layer_counts[border_mask, :] = 0

        # Zero out ink layer counts outside rounded outer footprint (don't paint fake dark slate corners)
        outside = ~footprint_mask
        if outside.any():
            layer_counts[outside, :] = 0

    # Check if base filament merges with an active color channel (avoids duplicate AMS/extruder slot)
    base_merged_with: Optional[str] = None
    for ch in color_channels:
        if _filaments_match(params.base_filament, ch):
            base_merged_with = ch.name
            break

    voxel_vol_mm3 = voxel_xy_mm * voxel_xy_mm * lh
    estimates: list[FilamentUsageEstimate] = []
    merged_base_vol = 0.0
    if base_layers > 0:
        base_vol = grid_w * grid_h * base_layers * voxel_vol_mm3
        if base_merged_with is None:
            base_grams = (base_vol * params.base_filament.density) / 1000.0
            estimates.append(
                FilamentUsageEstimate(
                    role="base",
                    name=params.base_filament.name,
                    color_hex=normalize_hex_color(params.base_filament.color_hex),
                    volume_mm3=round(base_vol, 2),
                    grams=round(base_grams, 2),
                    layer_count=base_layers,
                )
            )
        else:
            merged_base_vol = base_vol

    for idx, ch in enumerate(color_channels):
        voxels = int(layer_counts[:, :, idx].sum())
        vol = voxels * voxel_vol_mm3
        layers_used = int((layer_counts[:, :, idx] > 0).any() and layer_counts[:, :, idx].max() or 0)
        if base_merged_with == ch.name and merged_base_vol > 0:
            vol += merged_base_vol
            layers_used += base_layers
            merged_base_vol = 0.0
        grams = (vol * ch.density) / 1000.0
        estimates.append(
            FilamentUsageEstimate(
                role=ch.role,
                name=ch.name,
                color_hex=normalize_hex_color(ch.color_hex),
                volume_mm3=round(vol, 2),
                grams=round(grams, 2),
                layer_count=layers_used,
            )
        )

    active_slot_count = len([e for e in estimates if e.volume_mm3 > 0])
    border_layers_count = (
        max(color_layers, int(round(border_height / max(0.04, lh))))
        if (border_mask is not None and border_mask.any())
        else 0
    )
    if border_mask is not None and border_mask.any():
        border_vol = int(border_mask.sum()) * border_layers_count * voxel_vol_mm3
        border_grams = (border_vol * params.base_filament.density) / 1000.0
        matches_existing = any(
            normalize_hex_color(e.color_hex) == border_hex for e in estimates
        )
        estimates.append(
            FilamentUsageEstimate(
                role="border",
                name="Solid Border",
                color_hex=border_hex,
                volume_mm3=round(border_vol, 2),
                grams=round(border_grams, 2),
                layer_count=border_layers_count,
            )
        )
        if not matches_existing:
            active_slot_count += 1

    return SolvedLayerStack(
        grid_w=grid_w,
        grid_h=grid_h,
        width_mm=float(params.width_mm),
        height_mm=float(params.height_mm),
        voxel_xy_mm=voxel_xy_mm,
        layer_height_mm=lh,
        base_layers=base_layers,
        color_layers=color_layers,
        total_layers=base_layers + max(color_layers, border_layers_count),
        snapped_base_mm=snapped_base_mm,
        snapped_total_mm=round((base_layers + max(color_layers, border_layers_count)) * lh, 4),
        base_filament=params.base_filament,
        base_merged_with=base_merged_with,
        color_channels=color_channels,
        layer_counts=layer_counts,
        simulated_rgb=simulated_rgb,
        filament_estimates=estimates,
        active_slot_count=active_slot_count,
        border_enabled=border_enabled,
        border_thickness_mm=border_thick,
        border_height_mm=border_height,
        border_color_hex=border_hex,
        border_radius_mm=border_rad,
        footprint_mask=footprint_mask,
        border_mask=border_mask,
    )


def render_preview_png(stack: SolvedLayerStack, max_width: int = 900) -> bytes:
    img = Image.fromarray(stack.simulated_rgb, mode="RGB")
    if img.width > max_width:
        ratio = max_width / float(img.width)
        img = img.resize((max_width, max(1, int(round(img.height * ratio)))), Image.Resampling.NEAREST)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _encode_side_strip_png(
    layer_counts_edge: np.ndarray,
    border_mask_edge: Optional[np.ndarray],
    channel_colors_u8: list[np.ndarray],
    border_color_u8: np.ndarray,
    base_color_u8: np.ndarray,
    color_layers: int,
) -> str:
    """
    Build a crisp (color_layers, edge_len, 3) cross-section PNG data URL showing the EXACT
    physical filament color stacked at each layer along one outer edge of the print.
    Image row 0 is the TOP layer (z = color_layers-1), row -1 is the bottom (z = 0).
    """
    edge_len = layer_counts_edge.shape[0]
    strip = np.broadcast_to(base_color_u8, (max(1, color_layers), edge_len, 3)).copy()
    for u in range(edge_len):
        if border_mask_edge is not None and border_mask_edge[u]:
            strip[:, u, :] = border_color_u8
            continue
        z_cur = 0
        for ch_idx, c_u8 in enumerate(channel_colors_u8):
            cnt = int(layer_counts_edge[u, ch_idx])
            if cnt <= 0:
                continue
            z_end = min(color_layers, z_cur + cnt)
            if z_end > z_cur:
                # Top layer z_end-1 maps to row 0
                r_top = color_layers - z_end
                r_bot = color_layers - z_cur
                strip[r_top:r_bot, u, :] = c_u8
            z_cur = z_end
    buf = io.BytesIO()
    Image.fromarray(strip, mode="RGB").save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def build_3d_preview_grid(stack: SolvedLayerStack, max_dim: int = 96) -> dict:
    """Downsampled height & color grid plus exact 4-edge CMYK layer cross-section PNGs."""
    scale = min(1.0, float(max_dim) / max(stack.grid_w, stack.grid_h))
    out_w = max(2, int(round(stack.grid_w * scale)))
    out_h = max(2, int(round(stack.grid_h * scale)))

    color_img = Image.fromarray(stack.simulated_rgb, mode="RGB").resize((out_w, out_h), Image.Resampling.BILINEAR)
    colors_arr = np.asarray(color_img, dtype=np.uint8)

    # Height per column in mm
    total_col_layers = stack.base_layers + stack.layer_counts.sum(axis=-1).astype(np.float32)
    if stack.border_mask is not None:
        total_col_layers = np.where(stack.border_mask, stack.total_layers, total_col_layers)
    heights_arr = total_col_layers * stack.layer_height_mm
    h_img = Image.fromarray(heights_arr.astype(np.float32), mode="F").resize((out_w, out_h), Image.Resampling.BILINEAR)
    sampled_h = np.round(np.asarray(h_img, dtype=np.float32), 3)

    # Real cross-section side textures along all 4 outer edges of the color stack
    ch_colors_u8 = [
        np.clip(np.rint(_hex_to_rgb01(ch.color_hex) * 255.0), 0, 255).astype(np.uint8)
        for ch in stack.color_channels
    ]
    border_u8 = np.clip(np.rint(_hex_to_rgb01(stack.border_color_hex) * 255.0), 0, 255).astype(np.uint8)
    base_u8 = np.clip(np.rint(_hex_to_rgb01(stack.base_filament.color_hex) * 255.0), 0, 255).astype(np.uint8)

    # Sample the actual outermost active edge rows/cols inside the footprint (skipping rounded corner air)
    north_row = stack.layer_counts[0, :, :]
    south_row = stack.layer_counts[-1, :, :]
    west_col = stack.layer_counts[:, 0, :]
    east_col = stack.layer_counts[:, -1, :]

    bm_n = stack.border_mask[0, :] if stack.border_mask is not None else None
    bm_s = stack.border_mask[-1, :] if stack.border_mask is not None else None
    bm_w = stack.border_mask[:, 0] if stack.border_mask is not None else None
    bm_e = stack.border_mask[:, -1] if stack.border_mask is not None else None

    side_textures = {
        "north": _encode_side_strip_png(north_row[::-1], bm_n[::-1] if bm_n is not None else None, ch_colors_u8, border_u8, base_u8, stack.color_layers),
        "south": _encode_side_strip_png(south_row, bm_s, ch_colors_u8, border_u8, base_u8, stack.color_layers),
        "west": _encode_side_strip_png(west_col, bm_w, ch_colors_u8, border_u8, base_u8, stack.color_layers),
        "east": _encode_side_strip_png(east_col[::-1], bm_e[::-1] if bm_e is not None else None, ch_colors_u8, border_u8, base_u8, stack.color_layers),
    }

    return {
        "grid_w": out_w,
        "grid_h": out_h,
        "width_mm": round(stack.width_mm, 2),
        "height_mm": round(stack.height_mm, 2),
        "snapped_base_mm": round(stack.snapped_base_mm, 3),
        "snapped_total_mm": round(stack.snapped_total_mm, 3),
        "base_layers": stack.base_layers,
        "color_layers": stack.color_layers,
        "total_layers": stack.total_layers,
        "layer_height_mm": stack.layer_height_mm,
        "base_color_hex": normalize_hex_color(stack.base_filament.color_hex),
        "border_enabled": stack.border_enabled,
        "border_thickness_mm": round(stack.border_thickness_mm, 2),
        "border_color_hex": normalize_hex_color(stack.border_color_hex),
        "border_radius_mm": round(stack.border_radius_mm, 2),
        "side_textures": side_textures,
        "heights_mm": sampled_h.tolist(),
        "colors_rgb": colors_arr.tolist(),
    }
