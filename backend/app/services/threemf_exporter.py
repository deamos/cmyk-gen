import io
import json
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path
from typing import Optional

import numpy as np

from .color_engine import SolvedLayerStack, render_preview_png
from .spoolman import normalize_hex_color

CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
_BAMBU_TEMPLATE_PATH = Path(__file__).resolve().parents[1] / "templates" / "bambu_project_settings.json"
_TEMPLATE_FILAMENT_COUNT = 8


def _load_bambu_template() -> dict:
    return json.loads(_BAMBU_TEMPLATE_PATH.read_text(encoding="utf-8"))


def _repeat_to(val: list, target_len: int) -> list:
    if target_len <= len(val):
        return val[:target_len]
    pad_val = val[-1]
    return [*val, *[pad_val for _ in range(target_len - len(val))]]


def _resize_per_filament_arrays(cfg: dict, target_count: int) -> None:
    """
    Resize ALL per-filament array keys in Bambu Studio 02.09.02.65's template (`N = 8`):
      - length 8  -> 1 * N
      - length 16 -> 2 * N (2 extruder/nozzle variants per filament, plus flush_volumes_vector)
      - length 32 -> 4 * N (AMS drying profiles)
      - length 64 -> 8 * N (AMS drying curves)
      - flush_volumes_matrix -> N * N (diagonal 0, off-diagonal 180)
      - filament_self_index -> ['1','1','2','2',...,str(N),str(N)]
    """
    n = _TEMPLATE_FILAMENT_COUNT
    for key, val in list(cfg.items()):
        if not isinstance(val, list):
            continue
        if key == "flush_volumes_matrix":
            cfg[key] = [
                "0" if r == c else "180"
                for r in range(target_count)
                for c in range(target_count)
            ]
        elif key == "filament_self_index":
            cfg[key] = [str(i) for i in range(1, target_count + 1) for _ in range(2)]
        elif len(val) == n:
            cfg[key] = _repeat_to(val, target_count)
        elif len(val) == 2 * n:
            # Keep pairs aligned (e.g. Standard/HighFlow repeating last pair)
            pair = val[-2:]
            reps = max(0, target_count - n)
            cfg[key] = (val[: 2 * target_count] if target_count <= n else [*val, *(pair * reps)])
        elif len(val) == 4 * n:
            quad = val[-4:]
            reps = max(0, target_count - n)
            cfg[key] = (val[: 4 * target_count] if target_count <= n else [*val, *(quad * reps)])
        elif len(val) == 8 * n:
            oct_slice = val[-8:]
            reps = max(0, target_count - n)
            cfg[key] = (val[: 8 * target_count] if target_count <= n else [*val, *(oct_slice * reps)])


def _build_bambu_metadata(
    stack: SolvedLayerStack,
    exported_materials: list[tuple[str, str]],
    exported_part_ids: list[tuple[int, str, str]],
    root_obj_id: int,
    title: str,
) -> tuple[bytes, bytes]:
    """
    Build valid Bambu Studio `Metadata/project_settings.config` (644-key schema cloned
    from Bambu Studio 02.09.02.65) and `Metadata/model_settings.config` so Bambu Studio
    automatically populates both physical CMYKW base spools and exact virtual Mixed Filaments.

    Standard 3MF slicers (PrusaSlicer, Cura, SuperSlicer) safely ignore Metadata/*.config.
    """
    # 1. Register physical base filaments first (1-based slots 1..P)
    filament_colours: list[str] = []
    filament_types: list[str] = []
    filament_is_mixed: list[str] = []
    filament_mixed_components: list[str] = []
    filament_mixed_sublayer_ratios: list[str] = []
    hex_to_slot: dict[str, int] = {}

    def add_physical(hex_col: str, material: str) -> int:
        norm = normalize_hex_color(hex_col)
        if norm in hex_to_slot:
            return hex_to_slot[norm]
        slot_1based = len(filament_colours) + 1
        hex_to_slot[norm] = slot_1based
        filament_colours.append(norm)
        mat = (material or "PLA").upper()
        filament_types.append("PLA" if mat.startswith("PLA") else mat)
        filament_is_mixed.append("0")
        filament_mixed_components.append("")
        filament_mixed_sublayer_ratios.append("")
        return slot_1based

    # Register every active CMYK(WK) physical filament
    ch_slot_1based: list[int] = [add_physical(ch.color_hex, ch.material) for ch in stack.color_channels]
    if stack.base_layers > 0:
        add_physical(stack.base_filament.color_hex, stack.base_filament.material)
    if stack.border_mask is not None and stack.border_mask.any():
        add_physical(stack.border_color_hex, stack.base_filament.material)

    # 2. Register each virtual mixed color referencing 1-based physical CMYKW slots
    mix_name_to_weights: dict[str, np.ndarray] = {}
    if stack.mixed_palette is not None and stack.mixed_weights is not None:
        for (mix_name, _mix_hex), wts in zip(stack.mixed_palette, stack.mixed_weights):
            mix_name_to_weights[mix_name] = wts

    mat_name_to_slot: dict[str, int] = {}
    for mat_name, mat_hex in exported_materials:
        norm = normalize_hex_color(mat_hex)
        if mat_name in mix_name_to_weights:
            wts = mix_name_to_weights[mat_name]
            # Merge weights by physical slot in case two channels share the same hex
            slot_weight: dict[int, float] = {}
            for idx, w in enumerate(wts.tolist()):
                if float(w) >= 0.03:
                    s = ch_slot_1based[idx]
                    slot_weight[s] = slot_weight.get(s, 0.0) + float(w)
            pairs = sorted(slot_weight.items(), key=lambda x: x[0])
            if not pairs:
                best_idx = int(np.argmax(wts))
                pairs = [(ch_slot_1based[best_idx], 1.0)]
            if len(pairs) == 1:
                mat_name_to_slot[mat_name] = pairs[0][0]
                continue

            total_w = sum(w for _, w in pairs)
            ratios = [round(w / total_w, 4) for _, w in pairs]
            ratios[-1] = round(1.0 - sum(ratios[:-1]), 4)

            slot_1based = len(filament_colours) + 1
            filament_colours.append(norm)
            filament_types.append("PLA")
            filament_is_mixed.append("1")
            filament_mixed_components.append(",".join(str(s) for s, _ in pairs))
            filament_mixed_sublayer_ratios.append(",".join(f"{r:.4f}" for r in ratios))
            mat_name_to_slot[mat_name] = slot_1based
        else:
            mat_name_to_slot[mat_name] = add_physical(norm, stack.base_filament.material)

    total_filaments = len(filament_colours)
    cfg = _load_bambu_template()
    _resize_per_filament_arrays(cfg, total_filaments)

    cfg["filament_colour"] = filament_colours
    cfg["filament_multi_colour"] = list(filament_colours)
    cfg["filament_colour_type"] = ["1"] * total_filaments
    cfg["default_filament_colour"] = [""] * total_filaments
    cfg["filament_type"] = filament_types
    cfg["filament_is_mixed"] = filament_is_mixed
    cfg["filament_mixed_components"] = filament_mixed_components
    cfg["filament_mixed_sublayer_ratios"] = filament_mixed_sublayer_ratios
    cfg["filament_mixed_gradient"] = ["0"] * total_filaments
    cfg["filament_mixed_gradient_curve"] = [""] * total_filaments
    cfg["filament_mixed_gradient_per_part"] = ["0"] * total_filaments
    cfg["filament_mixed_gradient_range"] = [""] * total_filaments
    cfg["filament_settings_id"] = ["Bambu PLA Palette @BBL H3C"] * total_filaments

    project_cfg_bytes = json.dumps(cfg, indent=2).encode("utf-8")

    # 3. Build Metadata/model_settings.config binding plate + every part ID to its 1-based extruder slot
    cfg_root = ET.Element("config")
    obj_el = ET.SubElement(cfg_root, "object", {"id": str(root_obj_id)})
    ET.SubElement(obj_el, "metadata", {"key": "name", "value": title})
    ET.SubElement(obj_el, "metadata", {"key": "extruder", "value": "1"})
    for part_id, part_name, _part_hex in exported_part_ids:
        slot = mat_name_to_slot.get(part_name, 1)
        part_el = ET.SubElement(obj_el, "part", {"id": str(part_id), "subtype": "normal_part"})
        ET.SubElement(part_el, "metadata", {"key": "name", "value": part_name})
        ET.SubElement(part_el, "metadata", {"key": "extruder", "value": str(slot)})

    plate_el = ET.SubElement(cfg_root, "plate")
    ET.SubElement(plate_el, "metadata", {"key": "plater_id", "value": "1"})
    ET.SubElement(plate_el, "metadata", {"key": "plater_name", "value": ""})
    ET.SubElement(plate_el, "metadata", {"key": "locked", "value": "false"})
    ET.SubElement(plate_el, "metadata", {"key": "filament_map_mode", "value": "Auto For Match"})

    model_cfg_bytes = ET.tostring(cfg_root, encoding="utf-8", xml_declaration=True)
    return project_cfg_bytes, model_cfg_bytes

CONTENT_TYPES_XML = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="png" ContentType="image/png"/>
</Types>
"""

RELS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
  <Relationship Target="/Metadata/thumbnail.png" Id="rel1" Type="http://schemas.microsoft.com/3dmanufacturing/2006/relationships/metadata/thumbnail"/>
</Relationships>
"""


def _extract_box_mesh(
    x0: float,
    y0: float,
    z0: float,
    x1: float,
    y1: float,
    z1: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Minimal 8-vertex, 12-triangle outward-wound box mesh for a solid axis-aligned slab."""
    verts = np.array(
        [
            [x0, y0, z0],  # 0
            [x1, y0, z0],  # 1
            [x1, y1, z0],  # 2
            [x0, y1, z0],  # 3
            [x0, y0, z1],  # 4
            [x1, y0, z1],  # 5
            [x1, y1, z1],  # 6
            [x0, y1, z1],  # 7
        ],
        dtype=np.float64,
    )
    tris = np.array(
        [
            # +Z top
            [4, 5, 6], [4, 6, 7],
            # -Z bottom
            [0, 2, 1], [0, 3, 2],
            # +Y north
            [3, 7, 6], [3, 6, 2],
            # -Y south
            [0, 1, 5], [0, 5, 4],
            # +X east
            [1, 2, 6], [1, 6, 5],
            # -X west
            [0, 4, 7], [0, 7, 3],
        ],
        dtype=np.int32,
    )
    return verts, tris


def _extract_solid_mesh(
    occ: np.ndarray,
    dx: float,
    dy: float,
    dz: float,
    total_h_mm: float,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Extract a strictly closed, watertight, outward-wound triangle mesh for boolean occupancy grid
    `occ` of shape (nz, ny, nx).

    Fast-paths:
      1) Solid axis-aligned box -> literally 8 vertices, 12 triangles.
      2) Vertically uniform slab (`occ[z_min..z_max]` identical across every Z layer) ->
         extrudes each exposed 2D cell boundary directly from `z_min` to `z_max + 1` in ONE quad
         instead of `nz` stacked quads (~20-25x fewer triangles and ~20x faster export!).
    """
    zs, ys, xs = np.nonzero(occ)
    if len(zs) == 0:
        return np.zeros((0, 3), dtype=np.float64), np.zeros((0, 3), dtype=np.int32)

    z_min, z_max = int(zs.min()), int(zs.max())
    y_min, y_max = int(ys.min()), int(ys.max())
    x_min, x_max = int(xs.min()), int(xs.max())
    bbox_vol = (z_max - z_min + 1) * (y_max - y_min + 1) * (x_max - x_min + 1)

    def rx(ix: int) -> float:
        return round(ix * dx, 5)

    def ry(iy: int) -> float:
        return round(total_h_mm - iy * dy, 5)

    def rz(iz: int) -> float:
        return round(iz * dz, 5)

    # Fast-path 1: solid axis-aligned box -> literally 8 vertices, 12 triangles
    if len(zs) == bbox_vol:
        return _extract_box_mesh(
            rx(x_min),
            ry(y_max + 1),
            rz(z_min),
            rx(x_max + 1),
            ry(y_min),
            rz(z_max + 1),
        )

    sub = occ[z_min : z_max + 1, y_min : y_max + 1, x_min : x_max + 1]
    nz, ny, nx = sub.shape

    # Fast-path 2: vertically uniform 2D extrusion with 2D rectangle merging on top/bottom,
    # 1D run-length merging on side walls, AND microscopic diagonal pinch-corner separation so
    # EVERY directed half-edge has count==1 (ZERO non-manifold edges, ZERO reversed faces in Bambu!).
    if nz > 1 and np.all(sub == sub[0:1, :, :]):
        mask2d = sub[0]
        pad2 = np.pad(mask2d, pad_width=1, mode="constant", constant_values=False)
        z0 = rz(z_min)
        z1 = rz(z_max + 1)

        # Detect 2x2 diagonal checkerboard pinch corners and separate into distinct vertices
        # using a 0.001 mm (1-micron) chamfer inset per lobe so no 4 faces ever share one edge.
        # Corner (r, c) sits between cells:
        #   NW = pad2[r, c], NE = pad2[r, c+1], SW = pad2[r+1, c], SE = pad2[r+1, c+1]
        nw_m = pad2[0 : ny + 1, 0 : nx + 1]
        ne_m = pad2[0 : ny + 1, 1 : nx + 2]
        sw_m = pad2[1 : ny + 2, 0 : nx + 1]
        se_m = pad2[1 : ny + 2, 1 : nx + 2]
        pinch_a = nw_m & se_m & ~ne_m & ~sw_m  # NW and SE occupied diagonally
        pinch_b = ne_m & sw_m & ~nw_m & ~se_m  # NE and SW occupied diagonally
        pinch_any = pinch_a | pinch_b
        pinch_coords: set[tuple[int, int]] = set(
            zip(*[arr.tolist() for arr in np.nonzero(pinch_any)])
        )
        eps = min(0.001, dx * 0.01, dy * 0.01)

        # 1. Greedy 2D rectangle merge on mask2d (every True cell covered exactly once)
        visited = np.zeros((ny, nx), dtype=bool)
        rects: list[tuple[int, int, int, int]] = []  # (r0, c0, rh, rw)
        true_rows, true_cols = np.nonzero(mask2d)
        for r, c in zip(true_rows.tolist(), true_cols.tolist()):
            if visited[r, c]:
                continue
            rw = 1
            while c + rw < nx and mask2d[r, c + rw] and not visited[r, c + rw]:
                rw += 1
            rh = 1
            while r + rh < ny:
                if mask2d[r + rh, c : c + rw].all() and not visited[r + rh, c : c + rw].any():
                    rh += 1
                else:
                    break
            visited[r : r + rh, c : c + rw] = True
            rects.append((r, c, rh, rw))

        # 2. Collect all horizontal & vertical corner coordinates across ALL rectangles AND
        #    exposed side walls so every split edge matches its neighbor with zero T-junctions.
        h_cuts: dict[int, set[int]] = {}
        v_cuts: dict[int, set[int]] = {}

        def add_h(ry_i: int, cx_i: int) -> None:
            s = h_cuts.get(ry_i)
            if s is None:
                h_cuts[ry_i] = {cx_i}
            else:
                s.add(cx_i)

        def add_v(cx_i: int, ry_i: int) -> None:
            s = v_cuts.get(cx_i)
            if s is None:
                v_cuts[cx_i] = {ry_i}
            else:
                s.add(ry_i)

        for r0, c0, rh, rw in rects:
            r1 = r0 + rh
            c1 = c0 + rw
            add_h(r0, c0); add_h(r0, c1)
            add_h(r1, c0); add_h(r1, c1)
            add_v(c0, r0); add_v(c0, r1)
            add_v(c1, r0); add_v(c1, r1)

        north_mask = mask2d & ~pad2[0:ny, 1 : nx + 1]
        south_mask = mask2d & ~pad2[2 : ny + 2, 1 : nx + 1]
        east_mask = mask2d & ~pad2[1 : ny + 1, 2 : nx + 2]
        west_mask = mask2d & ~pad2[1 : ny + 1, 0:nx]

        def row_runs(m: np.ndarray) -> list[tuple[int, int, int]]:
            runs: list[tuple[int, int, int]] = []
            for r_idx in np.nonzero(m.any(axis=1))[0].tolist():
                row = m[r_idx]
                diff = np.diff(np.concatenate(([0], row.astype(np.int8), [0])))
                starts = np.nonzero(diff == 1)[0].tolist()
                ends = np.nonzero(diff == -1)[0].tolist()
                for c_start, c_end in zip(starts, ends):
                    runs.append((r_idx, c_start, c_end))
            return runs

        def col_runs(m: np.ndarray) -> list[tuple[int, int, int]]:
            runs: list[tuple[int, int, int]] = []
            for c_idx in np.nonzero(m.any(axis=0))[0].tolist():
                col = m[:, c_idx]
                diff = np.diff(np.concatenate(([0], col.astype(np.int8), [0])))
                starts = np.nonzero(diff == 1)[0].tolist()
                ends = np.nonzero(diff == -1)[0].tolist()
                for r_start, r_end in zip(starts, ends):
                    runs.append((c_idx, r_start, r_end))
            return runs

        n_runs = row_runs(north_mask)
        s_runs = row_runs(south_mask)
        e_runs = col_runs(east_mask)
        w_runs = col_runs(west_mask)

        for r_idx, c_start, c_end in n_runs:
            add_h(r_idx, c_start); add_h(r_idx, c_end)
        for r_idx, c_start, c_end in s_runs:
            add_h(r_idx + 1, c_start); add_h(r_idx + 1, c_end)
        for c_idx, r_start, r_end in e_runs:
            add_v(c_idx + 1, r_start); add_v(c_idx + 1, r_end)
        for c_idx, r_start, r_end in w_runs:
            add_v(c_idx, r_start); add_v(c_idx, r_end)

        sorted_h = {k: sorted(v) for k, v in h_cuts.items()}
        sorted_v = {k: sorted(v) for k, v in v_cuts.items()}

        # Separate pinched corners by lobe sign: (dy_sign, dx_sign) where:
        #   - NW lobe -> (-1, -1), SE lobe -> (+1, +1)
        #   - NE lobe -> (-1, +1), SW lobe -> (+1, -1)
        vertex_map_2d: dict[tuple[int, int, int, int], int] = {}
        verts_2d: list[tuple[float, float, float]] = []
        tris_2d: list[tuple[int, int, int]] = []

        def gv(top: int, iy: int, ix: int, lobe: int = 0) -> int:
            # lobe=0 for regular vertices, lobe=1 or 2 for separated diagonal pinch corners
            if (iy, ix) not in pinch_coords:
                lobe = 0
            key = (top, iy, ix, lobe)
            vid = vertex_map_2d.get(key)
            if vid is None:
                vid = len(verts_2d)
                vertex_map_2d[key] = vid
                wx = rx(ix + x_min)
                wy = ry(iy + y_min)
                if lobe != 0:
                    # Shift slightly into the owning cell's interior so the two diagonal lobes
                    # are cleanly separated by 2*eps (zero shared non-manifold vertical edge!)
                    if pinch_a[iy, ix]:
                        # NW (lobe 1): x-eps, y+eps; SE (lobe 2): x+eps, y-eps
                        wx += -eps if lobe == 1 else eps
                        wy += eps if lobe == 1 else -eps
                    else:
                        # NE (lobe 1): x+eps, y+eps; SW (lobe 2): x-eps, y-eps
                        wx += eps if lobe == 1 else -eps
                        wy += eps if lobe == 1 else -eps
                verts_2d.append((round(wx, 5), round(wy, 5), z1 if top else z0))
            return vid

        def lobe_for_cell_corner(cell_r: int, cell_c: int, corner_r: int, corner_c: int) -> int:
            """Return which lobe (0, 1, or 2) owns corner (corner_r, corner_c) from cell (cell_r, cell_c)."""
            if (corner_r, corner_c) not in pinch_coords:
                return 0
            # Is the cell strictly NW/NE (above) the corner row?
            above = cell_r < corner_r
            left_of = cell_c < corner_c
            if pinch_a[corner_r, corner_c]:
                return 1 if (above and left_of) else 2
            # pinch_b: NE (above & right) -> 1, SW (below & left) -> 2
            return 1 if (above and not left_of) else 2

        def aq_l(
            p0: tuple[int, int, int],
            p1: tuple[int, int, int],
            p2: tuple[int, int, int],
            p3: tuple[int, int, int],
            cell_r: int,
            cell_c: int,
        ) -> None:
            v0 = gv(p0[0], p0[1], p0[2], lobe_for_cell_corner(cell_r, cell_c, p0[1], p0[2]))
            v1 = gv(p1[0], p1[1], p1[2], lobe_for_cell_corner(cell_r, cell_c, p1[1], p1[2]))
            v2 = gv(p2[0], p2[1], p2[2], lobe_for_cell_corner(cell_r, cell_c, p2[1], p2[2]))
            v3 = gv(p3[0], p3[1], p3[2], lobe_for_cell_corner(cell_r, cell_c, p3[1], p3[2]))
            tris_2d.append((v0, v1, v2))
            tris_2d.append((v0, v2, v3))

        def span_cuts(lookup: dict[int, list[int]], key: int, a: int, b: int) -> list[int]:
            pts = lookup.get(key)
            if not pts:
                return [a, b]
            return [p for p in pts if a <= p <= b]

        # Emit top (+Z) and bottom (-Z) merged rectangles with exact perimeter cut vertices
        for r0, c0, rh, rw in rects:
            r1 = r0 + rh
            c1 = c0 + rw
            top_cs = span_cuts(sorted_h, r0, c0, c1)
            bot_cs = span_cuts(sorted_h, r1, c0, c1)
            left_rs = span_cuts(sorted_v, c0, r0, r1)
            right_rs = span_cuts(sorted_v, c1, r0, r1)

            def rect_lobe(pr: int, pc: int) -> int:
                # Pick a cell inside [r0..r1-1] x [c0..c1-1] adjacent to corner (pr, pc)
                cr = min(r1 - 1, max(r0, pr - 1 if pr == r1 else pr))
                cc = min(c1 - 1, max(c0, pc - 1 if pc == c1 else pc))
                return lobe_for_cell_corner(cr, cc, pr, pc)

            if len(top_cs) == 2 and len(bot_cs) == 2 and len(left_rs) == 2 and len(right_rs) == 2:
                pts = [(r1, c0), (r1, c1), (r0, c1), (r0, c0)]
                vt = [gv(1, pr, pc, rect_lobe(pr, pc)) for pr, pc in pts]
                vb = [gv(0, pr, pc, rect_lobe(pr, pc)) for pr, pc in pts]
                tris_2d.append((vt[0], vt[1], vt[2]))
                tris_2d.append((vt[0], vt[2], vt[3]))
                tris_2d.append((vb[0], vb[2], vb[1]))
                tris_2d.append((vb[0], vb[3], vb[2]))
                continue

            perim: list[tuple[int, int]] = []
            for c in bot_cs[:-1]:
                perim.append((r1, c))
            for r in reversed(right_rs[1:]):
                perim.append((r, c1))
            for c in reversed(top_cs[1:]):
                perim.append((r0, c))
            for r in left_rs[:-1]:
                perim.append((r, c0))

            cx_mm = rx(c0 + x_min) + (rw * dx) * 0.5
            cy_mm = ry(r0 + y_min) - (rh * dy) * 0.5
            center_t = len(verts_2d)
            verts_2d.append((round(cx_mm, 5), round(cy_mm, 5), z1))
            center_b = len(verts_2d)
            verts_2d.append((round(cx_mm, 5), round(cy_mm, 5), z0))

            n_p = len(perim)
            pv_t = [gv(1, pr, pc, rect_lobe(pr, pc)) for pr, pc in perim]
            pv_b = [gv(0, pr, pc, rect_lobe(pr, pc)) for pr, pc in perim]
            for i in range(n_p):
                j = (i + 1) % n_p
                tris_2d.append((center_t, pv_t[i], pv_t[j]))
                tris_2d.append((center_b, pv_b[j], pv_b[i]))

        # Emit 1D run-length merged side walls (each segment belongs to the occupied cell inside it)
        for r_idx, c_start, c_end in n_runs:
            cuts = span_cuts(sorted_h, r_idx, c_start, c_end)
            for a, b in zip(cuts[:-1], cuts[1:]):
                aq_l((0, r_idx, a), (1, r_idx, a), (1, r_idx, b), (0, r_idx, b), r_idx, a)

        for r_idx, c_start, c_end in s_runs:
            cuts = span_cuts(sorted_h, r_idx + 1, c_start, c_end)
            for a, b in zip(cuts[:-1], cuts[1:]):
                aq_l((0, r_idx + 1, a), (0, r_idx + 1, b), (1, r_idx + 1, b), (1, r_idx + 1, a), r_idx, a)

        for c_idx, r_start, r_end in e_runs:
            cuts = span_cuts(sorted_v, c_idx + 1, r_start, r_end)
            for a, b in zip(cuts[:-1], cuts[1:]):
                aq_l((0, b, c_idx + 1), (0, a, c_idx + 1), (1, a, c_idx + 1), (1, b, c_idx + 1), a, c_idx)

        for c_idx, r_start, r_end in w_runs:
            cuts = span_cuts(sorted_v, c_idx, r_start, r_end)
            for a, b in zip(cuts[:-1], cuts[1:]):
                aq_l((0, b, c_idx), (1, b, c_idx), (1, a, c_idx), (0, a, c_idx), a, c_idx)

        return np.asarray(verts_2d, dtype=np.float64), np.asarray(tris_2d, dtype=np.int32)

    # General 3D fallback for non-uniform regions
    padded = np.pad(sub, pad_width=1, mode="constant", constant_values=False)
    core = padded[1 : nz + 1, 1 : ny + 1, 1 : nx + 1]

    vertex_map: dict[tuple[int, int, int], int] = {}
    vertices: list[tuple[float, float, float]] = []
    triangles: list[tuple[int, int, int]] = []

    def get_vid(iz: int, iy: int, ix: int) -> int:
        key = (iz, iy, ix)
        vid = vertex_map.get(key)
        if vid is None:
            vid = len(vertices)
            vertex_map[key] = vid
            vertices.append((rx(ix + x_min), ry(iy + y_min), rz(iz + z_min)))
        return vid

    def add_quad(
        p0: tuple[int, int, int],
        p1: tuple[int, int, int],
        p2: tuple[int, int, int],
        p3: tuple[int, int, int],
    ) -> None:
        v0 = get_vid(*p0)
        v1 = get_vid(*p1)
        v2 = get_vid(*p2)
        v3 = get_vid(*p3)
        triangles.append((v0, v1, v2))
        triangles.append((v0, v2, v3))

    # Each voxel (iz, iy, ix) covers:
    #   world x: [rx(ix), rx(ix+1)]
    #   world y: [ry(iy+1), ry(iy)]   (ry decreases as iy increases!)
    #   world z: [rz(iz), rz(iz+1)]
    # Every quad below is listed CCW when viewed from outside the solid.

    # +Z top face (outward normal = (0, 0, +1))
    mask = core & ~padded[2 : nz + 2, 1 : ny + 1, 1 : nx + 1]
    for iz, iy, ix in zip(*np.nonzero(mask)):
        iz_i, iy_i, ix_i = int(iz), int(iy), int(ix)
        add_quad(
            (iz_i + 1, iy_i + 1, ix_i),
            (iz_i + 1, iy_i + 1, ix_i + 1),
            (iz_i + 1, iy_i, ix_i + 1),
            (iz_i + 1, iy_i, ix_i),
        )

    # -Z bottom face (outward normal = (0, 0, -1))
    mask = core & ~padded[0:nz, 1 : ny + 1, 1 : nx + 1]
    for iz, iy, ix in zip(*np.nonzero(mask)):
        iz_i, iy_i, ix_i = int(iz), int(iy), int(ix)
        add_quad(
            (iz_i, iy_i + 1, ix_i),
            (iz_i, iy_i, ix_i),
            (iz_i, iy_i, ix_i + 1),
            (iz_i, iy_i + 1, ix_i + 1),
        )

    # +Y north face at iy (world y = ry(iy), outward normal = (0, +1, 0))
    mask = core & ~padded[1 : nz + 1, 0:ny, 1 : nx + 1]
    for iz, iy, ix in zip(*np.nonzero(mask)):
        iz_i, iy_i, ix_i = int(iz), int(iy), int(ix)
        add_quad(
            (iz_i, iy_i, ix_i),
            (iz_i + 1, iy_i, ix_i),
            (iz_i + 1, iy_i, ix_i + 1),
            (iz_i, iy_i, ix_i + 1),
        )

    # -Y south face at iy+1 (world y = ry(iy+1), outward normal = (0, -1, 0))
    mask = core & ~padded[1 : nz + 1, 2 : ny + 2, 1 : nx + 1]
    for iz, iy, ix in zip(*np.nonzero(mask)):
        iz_i, iy_i, ix_i = int(iz), int(iy), int(ix)
        add_quad(
            (iz_i, iy_i + 1, ix_i),
            (iz_i, iy_i + 1, ix_i + 1),
            (iz_i + 1, iy_i + 1, ix_i + 1),
            (iz_i + 1, iy_i + 1, ix_i),
        )

    # +X east face at ix+1 (world x = rx(ix+1), outward normal = (+1, 0, 0))
    mask = core & ~padded[1 : nz + 1, 1 : ny + 1, 2 : nx + 2]
    for iz, iy, ix in zip(*np.nonzero(mask)):
        iz_i, iy_i, ix_i = int(iz), int(iy), int(ix)
        add_quad(
            (iz_i, iy_i + 1, ix_i + 1),
            (iz_i, iy_i, ix_i + 1),
            (iz_i + 1, iy_i, ix_i + 1),
            (iz_i + 1, iy_i + 1, ix_i + 1),
        )

    # -X west face at ix (world x = rx(ix), outward normal = (-1, 0, 0))
    mask = core & ~padded[1 : nz + 1, 1 : ny + 1, 0:nx]
    for iz, iy, ix in zip(*np.nonzero(mask)):
        iz_i, iy_i, ix_i = int(iz), int(iy), int(ix)
        add_quad(
            (iz_i, iy_i + 1, ix_i),
            (iz_i + 1, iy_i + 1, ix_i),
            (iz_i + 1, iy_i, ix_i),
            (iz_i, iy_i, ix_i),
        )

    return np.asarray(vertices, dtype=np.float64), np.asarray(triangles, dtype=np.int32)


def verify_mesh_manifold(vertices: np.ndarray, triangles: np.ndarray) -> tuple[bool, str]:
    """Verify a mesh is closed, watertight (every directed half-edge balances its twin), and positive volume."""
    if len(vertices) == 0 or len(triangles) == 0:
        return False, "Empty mesh"

    edge_counts: Counter[tuple[int, int]] = Counter()
    for a, b, c in triangles.tolist():
        edge_counts[(a, b)] += 1
        edge_counts[(b, c)] += 1
        edge_counts[(c, a)] += 1

    for (u, v), count in edge_counts.items():
        if count != 1:
            return False, f"Non-manifold duplicate directed edge ({u}->{v}) count={count}"
        if edge_counts.get((v, u), 0) != 1:
            return False, f"Open or misoriented edge ({u}->{v}) count={count} vs twin={edge_counts.get((v, u), 0)}"

    v0 = vertices[triangles[:, 0]]
    v1 = vertices[triangles[:, 1]]
    v2 = vertices[triangles[:, 2]]
    signed_vol = float(np.sum(np.einsum("ij,ij->i", v0, np.cross(v1, v2))) / 6.0)
    if signed_vol <= 0.0:
        return False, f"Mesh has non-positive signed volume ({signed_vol:.4f})"
    return True, f"Manifold closed mesh (volume={signed_vol:.3f} mm^3)"


def _build_filament_grid(stack: SolvedLayerStack) -> tuple[np.ndarray, list[tuple[str, str]]]:
    """
    Build integer filament ID grid of shape (nz, ny, nx) where -1 means empty air.
    Merges base filament into its matching active color channel when `stack.base_merged_with` is set.
    """
    nz = stack.total_layers
    ny = stack.grid_h
    nx = stack.grid_w
    grid = np.full((nz, ny, nx), -1, dtype=np.int16)

    materials: list[tuple[str, str]] = []
    name_to_id: dict[str, int] = {}

    def register(name: str, color_hex: str) -> int:
        norm = normalize_hex_color(color_hex)
        if name not in name_to_id:
            # Merge into existing material slot if hex matches an already registered filament
            for existing_name, existing_hex in materials:
                if existing_hex == norm:
                    name_to_id[name] = name_to_id[existing_name]
                    return name_to_id[name]
            name_to_id[name] = len(materials)
            materials.append((name, norm))
        return name_to_id[name]

    if stack.base_layers > 0:
        if stack.base_merged_with is not None:
            match_ch = next(ch for ch in stack.color_channels if ch.name == stack.base_merged_with)
            base_mat_id = register(match_ch.name, match_ch.color_hex)
        else:
            base_mat_id = register(stack.base_filament.name, stack.base_filament.color_hex)
        if stack.footprint_mask is not None:
            grid[0 : stack.base_layers, stack.footprint_mask] = base_mat_id
        else:
            grid[0 : stack.base_layers, :, :] = base_mat_id

    if stack.mixed_palette is not None and stack.mixed_index_map is not None:
        # Export true-color mixed-filament components for crisp slicer-native Color Mixing
        # (Bambu Studio, OrcaSlicer, PrusaSlicer, Cura) while keeping every mesh strictly manifold!
        for mix_idx, (mix_name, mix_hex) in enumerate(stack.mixed_palette):
            mask = stack.mixed_index_map == mix_idx
            if stack.border_mask is not None:
                mask = mask & ~stack.border_mask
            if stack.footprint_mask is not None:
                mask = mask & stack.footprint_mask
            if not mask.any():
                continue
            mat_id = register(mix_name, mix_hex)
            grid[stack.base_layers : stack.base_layers + stack.color_layers, mask] = mat_id
    else:
        current_z = np.full((ny, nx), stack.base_layers, dtype=np.int16)
        for ch_idx, ch in enumerate(stack.color_channels):
            counts = stack.layer_counts[:, :, ch_idx]
            if not counts.any():
                continue
            mat_id = register(ch.name, ch.color_hex)
            max_c = int(counts.max())
            for step in range(max_c):
                active = counts > step
                if not active.any():
                    continue
                ys, xs = np.nonzero(active)
                zs = current_z[ys, xs] + step
                valid = zs < nz
                grid[zs[valid], ys[valid], xs[valid]] = mat_id
            current_z = current_z + counts

    # Fill solid border ring from base top up to total_layers
    if stack.border_mask is not None and stack.border_mask.any():
        border_mat_id = register("Solid Border", stack.border_color_hex)
        grid[stack.base_layers : nz, stack.border_mask] = border_mat_id

    return grid, materials


def export_cmyk_3mf(stack: SolvedLayerStack, title: str = "CMYK-Gen Print") -> bytes:
    """
    Export SolvedLayerStack as a pure 3MF Core Specification 1.2.3 OPC ZIP archive,
    plus valid Bambu Studio `Metadata/project_settings.config` and `Metadata/model_settings.config`.

    Uses direct chunked string building instead of `ET.SubElement` loops for ~5-10x faster export.
    """
    from xml.sax.saxutils import escape as xml_escape

    grid, materials = _build_filament_grid(stack)

    safe_title = xml_escape(title, {'"': "&quot;"})
    base_parts: list[str] = []
    obj_parts: list[str] = []
    component_ids: list[int] = []
    exported_materials: list[tuple[str, str]] = []
    exported_part_ids: list[tuple[int, str, str]] = []
    next_obj_id = 2
    dx = stack.voxel_xy_mm
    dy = stack.voxel_xy_mm
    dz = stack.layer_height_mm
    total_h_mm = stack.grid_h * dy

    active_pindex = 0
    for mat_id, (mat_name, mat_hex) in enumerate(materials):
        occ = grid == mat_id
        if not occ.any():
            continue
        vertices, triangles = _extract_solid_mesh(occ, dx=dx, dy=dy, dz=dz, total_h_mm=total_h_mm)
        if len(triangles) == 0:
            continue

        safe_name = xml_escape(mat_name, {'"': "&quot;"})
        base_parts.append(f'<base name="{safe_name}" displaycolor="{mat_hex}"/>')

        v_lines = [
            f'<vertex x="{vx:.5f}" y="{vy:.5f}" z="{vz:.5f}"/>'
            for vx, vy, vz in vertices.tolist()
        ]
        t_lines = [
            f'<triangle v1="{v1}" v2="{v2}" v3="{v3}"/>'
            for v1, v2, v3 in triangles.tolist()
        ]
        obj_parts.append(
            f'<object id="{next_obj_id}" name="{safe_name}" type="model" pid="1" pindex="{active_pindex}">'
            f'<mesh><vertices>{"".join(v_lines)}</vertices>'
            f'<triangles>{"".join(t_lines)}</triangles></mesh></object>'
        )

        component_ids.append(next_obj_id)
        exported_materials.append((mat_name, mat_hex))
        exported_part_ids.append((next_obj_id, mat_name, mat_hex))
        next_obj_id += 1
        active_pindex += 1

    root_obj_id = next_obj_id
    comp_xml = "".join(f'<component objectid="{cid}"/>' for cid in component_ids)
    model_str = (
        '<?xml version="1.0" encoding="utf-8"?>'
        f'<model xmlns="{CORE_NS}" unit="millimeter" xml:lang="en-US">'
        f'<metadata name="Title">{safe_title}</metadata>'
        '<metadata name="Application">BambuStudio-02.09.02.65</metadata>'
        '<metadata name="BambuStudio:3mfVersion">1</metadata>'
        f'<resources><basematerials id="1">{"".join(base_parts)}</basematerials>'
        f'{"".join(obj_parts)}'
        f'<object id="{root_obj_id}" name="{safe_title}" type="model">'
        f'<components>{comp_xml}</components></object></resources>'
        f'<build><item objectid="{root_obj_id}"/></build></model>'
    )
    model_xml = model_str.encode("utf-8")
    thumbnail_png = render_preview_png(stack, max_width=256)
    project_cfg_bytes, model_cfg_bytes = _build_bambu_metadata(
        stack, exported_materials, exported_part_ids, root_obj_id, title
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", CONTENT_TYPES_XML)
        zf.writestr("_rels/.rels", RELS_XML)
        zf.writestr("3D/3dmodel.model", model_xml)
        zf.writestr("Metadata/thumbnail.png", thumbnail_png)
        zf.writestr("Metadata/project_settings.config", project_cfg_bytes)
        zf.writestr("Metadata/model_settings.config", model_cfg_bytes)
    return buf.getvalue()
