import io
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
from PIL import Image

from backend.app.schemas import FilamentChannel, PrintParameters
from backend.app.services.color_engine import solve_cmyk_layers
from backend.app.services.threemf_exporter import CORE_NS, export_cmyk_3mf, verify_mesh_manifold


def _sample_filaments() -> dict[str, FilamentChannel]:
    return {
        "cyan": FilamentChannel(role="cyan", name="Bambu Cyan", color_hex="#0086D6", transmission_distance=3.5),
        "magenta": FilamentChannel(role="magenta", name="Bambu Magenta", color_hex="#EC008C", transmission_distance=3.0),
        "yellow": FilamentChannel(role="yellow", name="Bambu Yellow", color_hex="#F4EE2A", transmission_distance=6.0),
        "white": FilamentChannel(role="white", name="Bambu Jade White", color_hex="#FFFFFF", transmission_distance=5.0),
    }


def _parse_meshes(archive_bytes: bytes):
    zf = zipfile.ZipFile(io.BytesIO(archive_bytes))
    names = set(zf.namelist())
    assert "[Content_Types].xml" in names
    assert "_rels/.rels" in names
    assert "3D/3dmodel.model" in names
    assert "Metadata/thumbnail.png" in names

    xml_text = zf.read("3D/3dmodel.model").decode("utf-8")
    root = ET.fromstring(xml_text)
    ns = {"m": CORE_NS}
    bases = root.findall(".//m:basematerials/m:base", ns)
    meshes = []
    for obj in root.findall(".//m:resources/m:object", ns):
        mesh_el = obj.find("m:mesh", ns)
        if mesh_el is None:
            continue
        verts = np.array(
            [
                [float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"])]
                for v in mesh_el.findall("./m:vertices/m:vertex", ns)
            ],
            dtype=np.float64,
        )
        tris = np.array(
            [
                [int(t.attrib["v1"]), int(t.attrib["v2"]), int(t.attrib["v3"])]
                for t in mesh_el.findall("./m:triangles/m:triangle", ns)
            ],
            dtype=np.int32,
        )
        meshes.append((obj.attrib.get("name", ""), verts, tris))
    return xml_text, root, bases, meshes


def test_export_produces_valid_core_3mf_opc_archive():
    img = Image.new("RGB", (12, 12))
    for y in range(12):
        for x in range(12):
            img.putpixel((x, y), (0, 200, 255) if x < 6 else (255, 40, 180))
    params = PrintParameters(
        width_mm=12.0,
        height_mm=12.0,
        total_thickness_mm=0.96,
        layer_height_mm=0.08,
        base_thickness_mm=0.24,
        pixel_size_mm=1.0,
        dither=False,
        filaments=_sample_filaments(),
        base_filament=FilamentChannel(role="white", name="Bambu Jade White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(img, params)
    data = export_cmyk_3mf(stack, title="TestPlate")
    xml_text, root, bases, meshes = _parse_meshes(data)
    assert root.attrib["unit"] == "millimeter"
    assert "bambu" not in xml_text.lower() or "Bambu" in xml_text
    assert "slic3rpe" not in xml_text.lower()
    assert len(bases) == len(meshes) >= 2


def test_every_exported_filament_mesh_is_watertight_manifold_and_bounded():
    img = Image.new("RGB", (10, 10))
    for y in range(10):
        for x in range(10):
            img.putpixel((x, y), (20, 180, 220) if (x + y) % 2 == 0 else (230, 190, 20))
    params = PrintParameters(
        width_mm=10.0,
        height_mm=10.0,
        total_thickness_mm=0.80,
        layer_height_mm=0.08,
        base_thickness_mm=0.24,
        pixel_size_mm=1.0,
        dither=False,
        filaments=_sample_filaments(),
        base_filament=FilamentChannel(role="base", name="Distinct Grey Base", color_hex="#888888", transmission_distance=2.0),
    )
    stack = solve_cmyk_layers(img, params)
    data = export_cmyk_3mf(stack, title="Checker")
    _, _, _, meshes = _parse_meshes(data)
    assert len(meshes) > 0
    for name, verts, tris in meshes:
        ok, msg = verify_mesh_manifold(verts, tris)
        assert ok, f"Mesh {name} failed manifold check: {msg}"
        assert verts[:, 0].min() >= -1e-4 and verts[:, 0].max() <= 10.0 + 1e-4
        assert verts[:, 1].min() >= -1e-4 and verts[:, 1].max() <= 10.0 + 1e-4
        assert verts[:, 2].min() >= -1e-4 and verts[:, 2].max() <= 0.80 + 1e-4


def test_matching_base_and_white_filament_merge_into_single_material_slot():
    img = Image.new("RGB", (8, 8), color=(255, 255, 255))
    params = PrintParameters(
        width_mm=16.0,
        height_mm=16.0,
        total_thickness_mm=0.80,
        layer_height_mm=0.08,
        base_thickness_mm=0.40,
        pixel_size_mm=2.0,
        dither=False,
        filaments=_sample_filaments(),
        base_filament=FilamentChannel(role="white", name="Bambu Jade White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(img, params)
    assert stack.base_merged_with == "Bambu Jade White"
    _, _, bases, meshes = _parse_meshes(export_cmyk_3mf(stack))
    assert len(bases) == 1
    assert len(meshes) == 1


def test_distinct_base_color_gets_dedicated_component_and_zero_base_thickness_works():
    img = Image.new("RGB", (6, 6), color=(0, 200, 255))
    params_distinct = PrintParameters(
        width_mm=12.0, height_mm=12.0, total_thickness_mm=0.64, layer_height_mm=0.08, base_thickness_mm=0.24,
        pixel_size_mm=2.0, dither=False, filaments=_sample_filaments(),
        base_filament=FilamentChannel(role="base", name="Black Base", color_hex="#000000", transmission_distance=0.6),
    )
    _, _, bases, _ = _parse_meshes(export_cmyk_3mf(solve_cmyk_layers(img, params_distinct)))
    assert any(b.attrib["name"] == "Black Base" for b in bases)

    params_zero = params_distinct.model_copy(update={"base_thickness_mm": 0.0})
    _, _, bases_z, meshes_z = _parse_meshes(export_cmyk_3mf(solve_cmyk_layers(img, params_zero)))
    assert not any(b.attrib["name"] == "Black Base" for b in bases_z)
    for name, verts, tris in meshes_z:
        ok, msg = verify_mesh_manifold(verts, tris)
        assert ok, f"Zero-base mesh {name} invalid: {msg}"


def test_greedy_meshing_reduces_triangle_count_on_uniform_regions():
    img = Image.new("RGB", (20, 20), color=(255, 255, 255))
    params = PrintParameters(
        width_mm=20.0, height_mm=20.0, total_thickness_mm=0.80, layer_height_mm=0.08, base_thickness_mm=0.40,
        pixel_size_mm=1.0, dither=False, filaments=_sample_filaments(),
        base_filament=FilamentChannel(role="white", name="Bambu Jade White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    _, _, _, meshes = _parse_meshes(export_cmyk_3mf(solve_cmyk_layers(img, params)))
    assert len(meshes) == 1
    assert len(meshes[0][2]) == 12


def test_solid_border_with_rounded_corners_exports_manifold_3mf_and_side_textures():
    from backend.app.services.color_engine import build_3d_preview_grid

    img = Image.new("RGB", (20, 20), color=(0, 180, 220))
    params = PrintParameters(
        width_mm=20.0,
        height_mm=20.0,
        total_thickness_mm=0.80,
        layer_height_mm=0.08,
        base_thickness_mm=0.24,
        pixel_size_mm=1.0,
        dither=False,
        border_enabled=True,
        border_thickness_mm=2.0,
        border_color_hex="#FF5500",
        border_radius_mm=3.0,
        filaments=_sample_filaments(),
        base_filament=FilamentChannel(role="white", name="Bambu Jade White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    stack = solve_cmyk_layers(img, params)
    p3d = build_3d_preview_grid(stack, max_dim=16)
    for edge in ("north", "south", "west", "east"):
        assert p3d["side_textures"][edge].startswith("data:image/png;base64,")

    _, _, bases, meshes = _parse_meshes(export_cmyk_3mf(stack))
    assert any(b.attrib["name"] == "Solid Border" and b.attrib["displaycolor"] == "#FF5500" for b in bases)
    for name, verts, tris in meshes:
        ok, msg = verify_mesh_manifold(verts, tris)
        assert ok, f"Bordered mesh {name} failed manifold check: {msg}"


def test_3mf_includes_full_bambu_mixed_filament_project_settings():
    import json

    img = Image.new("RGB", (12, 12), color=(85, 110, 72))
    params = PrintParameters(
        width_mm=12.0,
        height_mm=12.0,
        total_thickness_mm=0.96,
        layer_height_mm=0.08,
        base_thickness_mm=0.24,
        pixel_size_mm=1.0,
        dither=False,
        filaments={
            **_sample_filaments(),
            "black": FilamentChannel(role="black", name="Bambu Black", color_hex="#1A1A1A", transmission_distance=0.6),
        },
        base_filament=FilamentChannel(role="white", name="Bambu Jade White", color_hex="#FFFFFF", transmission_distance=5.0),
    )
    archive = export_cmyk_3mf(solve_cmyk_layers(img, params), title="OliveMix")
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        n = len(cfg["filament_colour"])
        assert cfg["version"] == "02.09.02.65"
        assert len(cfg["filament_is_mixed"]) == n
        assert len(cfg["filament_settings_id"]) == n
        assert len(cfg["filament_multi_colour"]) == n
        assert len(cfg["flush_volumes_matrix"]) == n * n
        assert len(cfg["flush_volumes_vector"]) == 2 * n
        assert len(cfg["filament_flow_ratio"]) == 2 * n
        assert len(cfg["filament_self_index"]) == 2 * n
        assert "1" in cfg["filament_is_mixed"]
        mixed_idx = cfg["filament_is_mixed"].index("1")
        ratios = [float(x) for x in cfg["filament_mixed_sublayer_ratios"][mixed_idx].split(",")]
        assert abs(sum(ratios) - 1.0) < 0.001
        model_cfg = ET.fromstring(zf.read("Metadata/model_settings.config").decode("utf-8"))
        assert model_cfg.find(".//plate/metadata[@key='plater_id']") is not None
        assert len(model_cfg.findall(".//part")) >= 1
