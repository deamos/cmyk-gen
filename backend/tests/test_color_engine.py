import numpy as np
import pytest
from PIL import Image

from backend.app.schemas import FilamentChannel, PrintParameters
from backend.app.services.color_engine import (
    _despeckle_index_map,
    _srgb_to_oklab,
    build_3d_preview_grid,
    render_preview_png,
    snap_print_stack,
    solve_cmyk_layers,
)


def _sample_filaments(include_black: bool = True) -> dict[str, FilamentChannel]:
    d = {
        "cyan": FilamentChannel(role="cyan", name="Cyan", color_hex="#0086D6", transmission_distance=3.5),
        "magenta": FilamentChannel(role="magenta", name="Magenta", color_hex="#EC008C", transmission_distance=3.0),
        "yellow": FilamentChannel(role="yellow", name="Yellow", color_hex="#F4EE2A", transmission_distance=6.0),
        "white": FilamentChannel(role="white", name="White", color_hex="#FFFFFF", transmission_distance=5.0),
    }
    if include_black:
        d["black"] = FilamentChannel(role="black", name="Black", color_hex="#1A1A1A", transmission_distance=0.6)
    return d


def _quadrant_image() -> Image.Image:
    img = Image.new("RGB", (40, 40))
    px = img.load()
    for y in range(40):
        for x in range(40):
            if y < 20 and x < 20:
                px[x, y] = (0, 220, 255)  # Cyan
            elif y < 20 and x >= 20:
                px[x, y] = (255, 0, 180)  # Magenta
            elif y >= 20 and x < 20:
                px[x, y] = (255, 240, 0)  # Yellow
            else:
                px[x, y] = (255, 255, 255)  # White
    return img


def test_snap_print_stack_snaps_base_and_enforces_minimum_one_color_layer():
    b, c, sb, st = snap_print_stack(total_thickness_mm=2.40, base_thickness_mm=0.50, layer_height_mm=0.08)
    assert b == 6
    assert sb == 0.48
    assert b + c == 30
    assert st == 2.40

    b2, c2, sb2, st2 = snap_print_stack(total_thickness_mm=0.40, base_thickness_mm=0.40, layer_height_mm=0.08)
    assert b2 == 5
    assert c2 == 1
    assert st2 == 0.48

    b3, c3, sb3, _ = snap_print_stack(total_thickness_mm=1.60, base_thickness_mm=0.0, layer_height_mm=0.08)
    assert b3 == 0
    assert sb3 == 0.0
    assert c3 == 20


def test_cmyk_solver_maps_pure_cyan_magenta_yellow_white_correctly():
    params = PrintParameters(
        width_mm=20.0,
        height_mm=20.0,
        total_thickness_mm=2.0,
        layer_height_mm=0.08,
        base_thickness_mm=0.40,
        pixel_size_mm=0.50,
        dither=False,
        filaments=_sample_filaments(include_black=False),
        base_filament=FilamentChannel(role="white", name="White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(_quadrant_image(), params)
    role_idx = {ch.role: i for i, ch in enumerate(stack.color_channels)}

    c_quad = stack.layer_counts[:15, :15]
    m_quad = stack.layer_counts[:15, 25:]
    y_quad = stack.layer_counts[25:, :15]
    w_quad = stack.layer_counts[25:, 25:]

    assert c_quad[:, :, role_idx["cyan"]].mean() > c_quad[:, :, role_idx["yellow"]].mean()
    assert m_quad[:, :, role_idx["magenta"]].mean() > m_quad[:, :, role_idx["cyan"]].mean()
    assert y_quad[:, :, role_idx["yellow"]].mean() > y_quad[:, :, role_idx["magenta"]].mean()
    assert w_quad[:, :, role_idx["cyan"]].max() == 0
    assert w_quad[:, :, role_idx["magenta"]].max() == 0
    assert w_quad[:, :, role_idx["yellow"]].max() == 0

    png = render_preview_png(stack)
    assert png.startswith(b"\x89PNG")
    preview3d = build_3d_preview_grid(stack, max_dim=16)
    assert preview3d["grid_w"] == 16 and preview3d["grid_h"] == 16


def test_cmyk_solver_uses_black_or_cmy_blend_for_deep_shadows_over_base():
    img = Image.new("RGB", (20, 20), color=(15, 15, 15))
    params = PrintParameters(
        width_mm=16.0,
        height_mm=16.0,
        total_thickness_mm=1.60,
        layer_height_mm=0.08,
        base_thickness_mm=0.40,
        pixel_size_mm=0.80,
        dither=False,
        filaments=_sample_filaments(include_black=True),
        base_filament=FilamentChannel(role="base", name="White Base", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(img, params)
    role_idx = {ch.role: i for i, ch in enumerate(stack.color_channels)}
    assert stack.layer_counts[:, :, role_idx["black"]].mean() > 0
    assert stack.simulated_rgb.mean() < 90


def test_extreme_aspect_ratio_and_large_dimensions_respect_max_grid_cells():
    img = Image.new("RGB", (100, 100), color=(120, 180, 200))
    params = PrintParameters(
        width_mm=500.0,
        height_mm=500.0,
        pixel_size_mm=0.20,
        filaments=_sample_filaments(include_black=False),
        base_filament=FilamentChannel(role="white", name="White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(img, params, max_grid_cells=4000)
    assert stack.grid_w * stack.grid_h <= 4000


def test_filament_estimates_reflect_base_thickness_and_density():
    img = Image.new("RGB", (10, 10), color=(255, 255, 255))
    base_ch = FilamentChannel(role="base", name="Custom Base", color_hex="#808080", transmission_distance=2.0, density=1.24)
    p1 = PrintParameters(
        width_mm=20.0, height_mm=20.0, total_thickness_mm=2.0, layer_height_mm=0.08, base_thickness_mm=0.40,
        pixel_size_mm=1.0, dither=False, filaments=_sample_filaments(include_black=False), base_filament=base_ch,
    )
    p2 = p1.model_copy(update={"base_thickness_mm": 0.80})
    s1 = solve_cmyk_layers(img, p1)
    s2 = solve_cmyk_layers(img, p2)
    b1 = next(e for e in s1.filament_estimates if e.role == "base")
    b2 = next(e for e in s2.filament_estimates if e.role == "base")
    assert b2.grams == pytest.approx(b1.grams * 2.0, rel=1e-2)


def test_edge_aware_despeckle_preserves_high_contrast_detail():
    # White dot (index 0) on black field (index 1) must be preserved;
    # near-identical gray dot (index 2) on black field (index 1) must be cleaned up.
    pal_srgb = np.array([[1.0, 1.0, 1.0], [0.05, 0.05, 0.05], [0.08, 0.08, 0.08]], dtype=np.float32)
    pal_oklab = _srgb_to_oklab(pal_srgb)

    idx_hi = np.ones((5, 5), dtype=np.int16)
    idx_hi[2, 2] = 0
    out_hi = _despeckle_index_map(idx_hi, pal_oklab=pal_oklab, max_oklab_dist=0.14)
    assert out_hi[2, 2] == 0

    idx_lo = np.ones((5, 5), dtype=np.int16)
    idx_lo[2, 2] = 2
    out_lo = _despeckle_index_map(idx_lo, pal_oklab=pal_oklab, max_oklab_dist=0.14)
    assert out_lo[2, 2] == 1


def test_serpentine_oklab_dither_smooth_gradient_succeeds():
    grad = np.zeros((32, 32, 3), dtype=np.uint8)
    for x in range(32):
        grad[:, x, 0] = int(200 + x)
        grad[:, x, 1] = int(80 + x * 4)
        grad[:, x, 2] = 20
    img = Image.fromarray(grad, mode="RGB")
    params = PrintParameters(
        width_mm=16.0,
        height_mm=16.0,
        total_thickness_mm=1.20,
        layer_height_mm=0.08,
        base_thickness_mm=0.40,
        pixel_size_mm=0.50,
        dither=True,
        dither_strength=0.9,
        despeckle=True,
        filaments=_sample_filaments(include_black=True),
        base_filament=FilamentChannel(role="white", name="White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(img, params)
    assert stack.simulated_rgb.shape == (32, 32, 3)
    # Warm orange-amber gradient should stay warm (R > G > B on average)
    assert stack.simulated_rgb[:, :, 0].mean() > stack.simulated_rgb[:, :, 1].mean()
    assert stack.simulated_rgb[:, :, 1].mean() > stack.simulated_rgb[:, :, 2].mean()
