import base64
import io
import math
from dataclasses import dataclass
from typing import Optional

import numpy as np
from PIL import Image, ImageEnhance, ImageOps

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
    # Optional mixed-color palette for slicer-native color mixing (e.g. Bambu Color Mixing)
    # List of (display_name, hex_color), matching CMYKW weight vectors, and int16 index map (grid_h, grid_w)
    mixed_palette: Optional[list[tuple[str, str]]] = None
    mixed_weights: Optional[list[np.ndarray]] = None
    mixed_index_map: Optional[np.ndarray] = None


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


def _srgb_to_oklab(rgb01: np.ndarray) -> np.ndarray:
    """Vectorized sRGB [0, 1] -> perceptual Oklab (L, a, b) conversion."""
    lin = _srgb_to_linear(np.clip(rgb01, 0.0, 1.0))
    r = lin[..., 0]
    g = lin[..., 1]
    b = lin[..., 2]
    l = np.cbrt(np.maximum(0.0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b))
    m = np.cbrt(np.maximum(0.0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b))
    s = np.cbrt(np.maximum(0.0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b))
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return np.stack([L, a, bb], axis=-1).astype(np.float32)


def _nearest_palette_oklab(src_rgb01: np.ndarray, pal_oklab: np.ndarray) -> np.ndarray:
    """Fast vectorized nearest-palette lookup in perceptual Oklab space."""
    src_lab = _srgb_to_oklab(src_rgb01)
    h, w, _ = src_lab.shape
    flat = src_lab.reshape(-1, 3)
    # Compute squared Euclidean distance in Oklab in chunks to cap peak memory
    out = np.empty(flat.shape[0], dtype=np.int16)
    chunk = 16384
    for start in range(0, flat.shape[0], chunk):
        part = flat[start : start + chunk]
        diff = part[:, None, :] - pal_oklab[None, :, :]
        dists = np.sum(diff * diff, axis=-1)
        out[start : start + chunk] = np.argmin(dists, axis=-1).astype(np.int16)
    return out.reshape(h, w)


def _serpentine_oklab_dither(
    src_rgb01: np.ndarray,
    pal_oklab: np.ndarray,
    strength: float,
) -> np.ndarray:
    """
    Serpentine Floyd-Steinberg error diffusion in perceptual Oklab space.
    Alternating row direction eliminates directional worm/hatch streaks in smooth gradients.
    """
    src_lab = _srgb_to_oklab(src_rgb01)
    h, w, _ = src_lab.shape
    k = int(pal_oklab.shape[0])
    # Flat Python lists keep inner loop tight and fast even on high-res prints
    work_l = src_lab[:, :, 0].ravel().tolist()
    work_a = src_lab[:, :, 1].ravel().tolist()
    work_b = src_lab[:, :, 2].ravel().tolist()
    pal_l = pal_oklab[:, 0].tolist()
    pal_a = pal_oklab[:, 1].tolist()
    pal_b = pal_oklab[:, 2].tolist()
    out = [0] * (h * w)
    s = float(max(0.0, min(1.0, strength)))

    # 7/16, 3/16, 5/16, 1/16 scaled by strength
    w_fwd = (7.0 / 16.0) * s
    w_dl = (3.0 / 16.0) * s
    w_d = (5.0 / 16.0) * s
    w_dr = (1.0 / 16.0) * s

    for y in range(h):
        row = y * w
        left_to_right = (y & 1) == 0
        xs = range(w) if left_to_right else range(w - 1, -1, -1)
        dx = 1 if left_to_right else -1
        for x in xs:
            idx = row + x
            ol = work_l[idx]
            oa = work_a[idx]
            ob = work_b[idx]

            best_i = 0
            dl0 = ol - pal_l[0]
            da0 = oa - pal_a[0]
            db0 = ob - pal_b[0]
            best_d = dl0 * dl0 + da0 * da0 + db0 * db0
            for j in range(1, k):
                dl = ol - pal_l[j]
                da = oa - pal_a[j]
                db = ob - pal_b[j]
                d = dl * dl + da * da + db * db
                if d < best_d:
                    best_d = d
                    best_i = j

            out[idx] = best_i
            el = ol - pal_l[best_i]
            ea = oa - pal_a[best_i]
            eb = ob - pal_b[best_i]

            nx = x + dx
            if 0 <= nx < w:
                ni = row + nx
                work_l[ni] += el * w_fwd
                work_a[ni] += ea * w_fwd
                work_b[ni] += eb * w_fwd
            if y + 1 < h:
                nrow = row + w
                ni = nrow + x
                work_l[ni] += el * w_d
                work_a[ni] += ea * w_d
                work_b[ni] += eb * w_d
                bx = x - dx
                if 0 <= bx < w:
                    ni = nrow + bx
                    work_l[ni] += el * w_dl
                    work_a[ni] += ea * w_dl
                    work_b[ni] += eb * w_dl
                if 0 <= nx < w:
                    ni = nrow + nx
                    work_l[ni] += el * w_dr
                    work_a[ni] += ea * w_dr
                    work_b[ni] += eb * w_dr

    return np.asarray(out, dtype=np.int16).reshape(h, w)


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
    voxel_xy = max(0.10, float(pixel_size_mm))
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


def _despeckle_index_map(
    idx_map: np.ndarray,
    pal_oklab: Optional[np.ndarray] = None,
    max_oklab_dist: float = 0.14,
) -> np.ndarray:
    """
    Edge-aware vectorized despeckle pass: any pixel with zero 4-connected neighbors sharing its
    color is replaced by its most frequent 4-connected neighbor ONLY when perceptually close
    (Oklab distance <= max_oklab_dist), preserving crisp high-contrast lettering and highlights.
    """
    h, w = idx_map.shape
    if h < 3 or w < 3:
        return idx_map
    out = idx_map.copy()
    core = out[1 : h - 1, 1 : w - 1]
    up = out[0 : h - 2, 1 : w - 1]
    down = out[2:h, 1 : w - 1]
    left = out[1 : h - 1, 0 : w - 2]
    right = out[1 : h - 1, 2:w]

    isolated = (core != up) & (core != down) & (core != left) & (core != right)
    if not isolated.any():
        return out

    ys, xs = np.nonzero(isolated)
    for r, c in zip(ys.tolist(), xs.tolist()):
        cur_id = int(core[r, c])
        vals = (int(up[r, c]), int(down[r, c]), int(left[r, c]), int(right[r, c]))
        best = max(set(vals), key=vals.count)
        if pal_oklab is not None:
            dist = float(np.linalg.norm(pal_oklab[cur_id] - pal_oklab[best]))
            if dist > max_oklab_dist:
                continue
        out[r + 1, c + 1] = best
    return out


def _rgb_to_hex(rgb_u8: tuple[int, int, int]) -> str:
    return f"#{int(rgb_u8[0]):02X}{int(rgb_u8[1]):02X}{int(rgb_u8[2]):02X}"


def _solve_cmykw_mix_weights(
    target_rgb01: np.ndarray,
    palette_srgb: np.ndarray,
    channel_roles: list[str],
    channel_tds: Optional[list[float]] = None,
) -> tuple[np.ndarray, str, tuple[int, int, int]]:
    """
    Solve real filament mixing weights summing to 1.0 against the user's ACTUAL filament hex
    colors with perceptual luminance emphasis and optional transmission-distance (TD) weighting.

    Returns (weights, human-readable recipe label, predicted sRGB uint8 tuple).
    """
    num_ch = len(channel_roles)
    target_s = np.clip(target_rgb01.astype(np.float32), 0.0, 1.0)
    pal_s = np.clip(palette_srgb.astype(np.float32), 0.0, 1.0)  # (K, 3)

    # Mild perceptual RGB channel weights so warm oranges/reds & green luminance match accurately
    ch_w = np.array([1.15, 1.35, 1.0], dtype=np.float32)

    # Gently boost more opaque filaments (lower TD) and dampen overly translucent ones during optimization
    if channel_tds is not None and len(channel_tds) == num_ch:
        td_arr = np.clip(np.asarray(channel_tds, dtype=np.float32), 0.4, 12.0)
        td_reg = 0.004 * (td_arr / float(np.median(td_arr)))
    else:
        td_reg = np.zeros(num_ch, dtype=np.float32)

    def project_simplex(v: np.ndarray) -> np.ndarray:
        u = np.sort(v)[::-1]
        cssv = np.cumsum(u) - 1.0
        ind = np.arange(1, len(u) + 1)
        cond = u - cssv / ind > 0
        rho = int(ind[cond][-1])
        theta = cssv[cond][-1] / float(rho)
        return np.maximum(v - theta, 0.0).astype(np.float32)

    A = pal_s.T * ch_w[:, None]
    t_w = target_s * ch_w
    AtA = A.T @ A
    At_t = A.T @ t_w
    lip = float(np.linalg.norm(AtA, ord=2)) + 1e-6
    step = 1.0 / lip

    w = np.full(num_ch, 1.0 / float(num_ch), dtype=np.float32)
    for _ in range(140):
        grad = (AtA @ w - At_t) + td_reg * w
        w = project_simplex(w - step * grad)

    # Softer 1% pruning threshold keeps subtle warm/cool tints that 2% dropped
    w = np.where(w >= 0.01, w, 0.0).astype(np.float32)
    total = float(w.sum())
    if total <= 1e-5:
        dists = np.sum((pal_s - target_s[None, :]) ** 2 * (ch_w[None, :] ** 2), axis=-1)
        w = np.zeros(num_ch, dtype=np.float32)
        w[int(np.argmin(dists))] = 1.0
    else:
        w /= total

    pred_srgb = np.clip(np.rint((pal_s.T @ w) * 255.0), 0, 255).astype(np.uint8)
    pred_tuple = (int(pred_srgb[0]), int(pred_srgb[1]), int(pred_srgb[2]))

    parts = []
    for role, wt in sorted(zip(channel_roles, w.tolist()), key=lambda x: -x[1]):
        pct = int(round(wt * 100))
        if pct >= 3:
            parts.append(f"{pct}%{role[0].upper()}")
    recipe = "+".join(parts) if parts else "Mix"
    return w, recipe, pred_tuple


def solve_cmyk_layers(
    img: Image.Image,
    params: PrintParameters,
    max_grid_cells: Optional[int] = None,
) -> SolvedLayerStack:
    """
    Smooth CMYK(WK) Color-Mixing Solver.

    Quantizes the image into a crisp, high-quality palette (default 16 smooth mixed colors —
    preserving full color quality both with and without Floyd-Steinberg dithering), computes
    exact CMYKW mixing recipes for each color, and exports true-color components in `<basematerials>`
    so slicers like Bambu Studio / OrcaSlicer / PrusaSlicer display the exact vivid image and
    map colors cleanly to your CMYKW mixing kit.
    """
    cap = settings.max_grid_cells if max_grid_cells is None else max_grid_cells
    base_layers, color_layers, snapped_base_mm, snapped_total_mm = snap_print_stack(
        params.total_thickness_mm, params.base_thickness_mm, params.layer_height_mm
    )
    grid_w, grid_h, voxel_xy_mm = _compute_grid_dimensions(
        params.width_mm, params.height_mm, params.pixel_size_mm, cap
    )

    rgb_u8 = prepare_working_rgb(img, grid_w, grid_h, params.base_filament.color_hex)

    cyan_ch = params.filaments["cyan"]
    magenta_ch = params.filaments["magenta"]
    yellow_ch = params.filaments["yellow"]
    white_ch = params.filaments.get("white")
    black_ch = params.filaments.get("black")

    # Active base filament palette (ordered backing-first: White -> Y -> M -> C -> K)
    color_channels: list[FilamentChannel] = []
    if white_ch is not None:
        color_channels.append(white_ch)
    color_channels.extend([yellow_ch, magenta_ch, cyan_ch])
    if black_ch is not None:
        color_channels.append(black_ch)
    channel_roles = [ch.role for ch in color_channels]
    channel_tds = [float(ch.transmission_distance or 3.0) for ch in color_channels]
    palette_srgb = np.stack([_hex_to_rgb01(ch.color_hex) for ch in color_channels], axis=0)

    # Quantize to a clean, smooth mixed-color palette (default 16, configurable 4..64).
    # Extract candidate colors with FASTOCTREE, solve each recipe against actual CMYKW filaments
    # (with perceptual + TD weighting), then map pixels using perceptual Oklab serpentine dithering!
    src_pil = Image.fromarray(rgb_u8, mode="RGB")
    if params.auto_contrast:
        src_pil = ImageOps.autocontrast(src_pil, cutoff=0.5)
    if abs(params.saturation - 1.0) > 0.01:
        src_pil = ImageEnhance.Color(src_pil).enhance(float(params.saturation))
    target_colors = max(4, min(64, int(params.max_colors)))
    pal_img = src_pil.quantize(colors=target_colors, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    q_idx_seed = np.asarray(pal_img, dtype=np.int16)
    raw_pal = pal_img.getpalette() or []
    unique_ids = np.unique(q_idx_seed)

    mixed_palette: list[tuple[str, str]] = []
    mixed_weights: list[np.ndarray] = []
    pal_pred_srgb: list[np.ndarray] = []
    seen_hex: dict[str, int] = {}

    for uid in unique_ids.tolist():
        r_u8 = int(raw_pal[uid * 3])
        g_u8 = int(raw_pal[uid * 3 + 1])
        b_u8 = int(raw_pal[uid * 3 + 2])
        rgb01 = np.array([r_u8 / 255.0, g_u8 / 255.0, b_u8 / 255.0], dtype=np.float32)
        wts, recipe, pred_rgb = _solve_cmykw_mix_weights(
            rgb01, palette_srgb, channel_roles, channel_tds=channel_tds
        )
        hex_col = _rgb_to_hex(pred_rgb)
        if hex_col in seen_hex:
            continue
        seen_hex[hex_col] = len(mixed_palette)
        mixed_palette.append((f"Mix {hex_col} ({recipe})", hex_col))
        mixed_weights.append(wts)
        pal_pred_srgb.append(
            np.array([pred_rgb[0] / 255.0, pred_rgb[1] / 255.0, pred_rgb[2] / 255.0], dtype=np.float32)
        )

    pal_pred_arr = np.stack(pal_pred_srgb, axis=0)
    pal_oklab = _srgb_to_oklab(pal_pred_arr)
    src_rgb01 = np.asarray(src_pil, dtype=np.float32) / 255.0

    strength = max(0.0, min(1.0, float(params.dither_strength))) if params.dither else 0.0
    if strength > 0.01:
        mixed_index_map = _serpentine_oklab_dither(src_rgb01, pal_oklab, strength)
    else:
        mixed_index_map = _nearest_palette_oklab(src_rgb01, pal_oklab)

    # Clean up isolated 1-pixel islands only when perceptually close to neighbors (preserves text/edges)
    if params.despeckle:
        mixed_index_map = _despeckle_index_map(mixed_index_map, pal_oklab=pal_oklab, max_oklab_dist=0.14)

    # Reconstruct crisp simulated RGB directly from quantized palette
    pal_rgb_u8 = np.array(
        [[int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16)] for _, h in mixed_palette],
        dtype=np.uint8,
    )
    simulated_rgb = pal_rgb_u8[mixed_index_map]

    # Distribute per-channel layer_counts from the CMYKW mixing weights so unit tests
    # and filament gram estimates accurately reflect actual C/M/Y/W/K filament usage.
    lh = params.layer_height_mm
    num_ch = len(color_channels)
    layer_counts = np.zeros((grid_h, grid_w, num_ch), dtype=np.int16)
    for mix_idx, wts in enumerate(mixed_weights):
        mask = mixed_index_map == mix_idx
        if not mask.any():
            continue
        scaled = wts * float(color_layers)
        ints = np.floor(scaled).astype(np.int16)
        remainder = int(color_layers - int(ints.sum()))
        if remainder > 0:
            fracs = scaled - ints
            top_order = np.argsort(-fracs)
            for k in range(remainder):
                ints[top_order[k % num_ch]] += 1
        layer_counts[mask] = ints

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

            # Keep simulated_rgb 100% pure image so the 3D vector border frame never shrinks
            # or bakes stale border pixels into the top texture!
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
        mixed_palette=mixed_palette,
        mixed_weights=mixed_weights,
        mixed_index_map=mixed_index_map,
    )


def render_preview_png(stack: SolvedLayerStack, max_width: int = 1200) -> bytes:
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
