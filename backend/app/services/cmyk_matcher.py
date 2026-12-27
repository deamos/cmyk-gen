import itertools
import math
from typing import Any, Optional

from ..schemas import CmykRecommendationResponse, FilamentChannel
from .spoolman import (
    default_td_for_color,
    estimate_remaining_weight,
    extract_transmission_distance,
    format_spool_display_name,
    normalize_hex_color,
)

# Ideal CMYK + White/Black target filament colors for perceptual Lab matching
TARGET_CMYK_HEX: dict[str, str] = {
    "cyan": "#0086D6",
    "magenta": "#EC008C",
    "yellow": "#F4EE2A",
    "white": "#FFFFFF",
    "black": "#1A1A1A",
}

CHANNEL_ORDER = ("cyan", "magenta", "yellow", "white", "black")


def _hex_to_rgb(hex_color: str) -> tuple[float, float, float]:
    norm = normalize_hex_color(hex_color).lstrip("#")
    return (
        int(norm[0:2], 16) / 255.0,
        int(norm[2:4], 16) / 255.0,
        int(norm[4:6], 16) / 255.0,
    )


def _rgb_to_lab(r: float, g: float, b: float) -> tuple[float, float, float]:
    def linearize(c: float) -> float:
        return ((c + 0.055) / 1.055) ** 2.4 if c > 0.04045 else c / 12.92

    rl, gl, bl = linearize(r), linearize(g), linearize(b)

    x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047
    y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000
    z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883

    def f(t: float) -> float:
        return t ** (1.0 / 3.0) if t > 0.008856 else (7.787 * t) + (16.0 / 116.0)

    fx, fy, fz = f(x), f(y), f(z)
    return ((116.0 * fy) - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))


def color_similarity_percent(hex_a: str, hex_b: str) -> float:
    """Returns 0..100 perceptual similarity based on CIE76 Lab Delta-E."""
    lab_a = _rgb_to_lab(*_hex_to_rgb(hex_a))
    lab_b = _rgb_to_lab(*_hex_to_rgb(hex_b))
    delta_e = math.sqrt(
        (lab_a[0] - lab_b[0]) ** 2
        + (lab_a[1] - lab_b[1]) ** 2
        + (lab_a[2] - lab_b[2]) ** 2
    )
    return round(max(0.0, min(100.0, (1.0 - (delta_e / 100.0)) * 100.0)), 1)


def _material_group(material: str) -> str:
    m = (material or "").strip().upper().replace("-", "").replace(" ", "")
    if m.startswith("PLA"):
        return "PLA"
    if m.startswith("PETG"):
        return "PETG"
    if m.startswith("ABS") or m.startswith("ASA"):
        return "ABS/ASA"
    return m or "UNKNOWN"


def _spool_to_channel(spool: dict[str, Any], role: str, score: float) -> FilamentChannel:
    filament = spool.get("filament") or {}
    vendor = (filament.get("vendor") or {}).get("name") or ""
    material = filament.get("material") or "PLA"
    color_hex = normalize_hex_color(filament.get("color_hex"))
    fallback_td = default_td_for_color(color_hex, material)
    td = extract_transmission_distance(spool, fallback_td=fallback_td)
    return FilamentChannel(
        role=role,  # type: ignore[arg-type]
        name=format_spool_display_name(spool),
        vendor=vendor,
        material=material,
        color_hex=color_hex,
        transmission_distance=td,
        density=float(filament.get("density") or 1.24),
        spool_id=int(spool["id"]),
        remaining_weight=estimate_remaining_weight(spool),
        match_score=score,
    )


def recommend_cmyk_set(
    spools: list[dict[str, Any]],
    material_filter: Optional[str] = None,
    include_empty: bool = False,
) -> CmykRecommendationResponse:
    """Select the best distinct CMYK(+W/K) filament set from Spoolman inventory."""
    warnings: list[str] = []
    norm_filter = _material_group(material_filter) if material_filter and material_filter.upper() != "ALL" else ""

    eligible: list[dict[str, Any]] = []
    for spool in spools:
        if spool.get("archived"):
            continue
        rem = estimate_remaining_weight(spool)
        if not include_empty and rem <= 0:
            continue
        fil = spool.get("filament") or {}
        if norm_filter and _material_group(fil.get("material") or "") != norm_filter:
            continue
        eligible.append(spool)

    if not eligible:
        warnings.append("No active matching spools found in Spoolman.")
        return CmykRecommendationResponse(
            selected={r: None for r in CHANNEL_ORDER},
            alternatives={r: [] for r in CHANNEL_ORDER},
            warnings=warnings,
            total_spools_evaluated=0,
        )

    # Compute similarity matrix per role
    ranked_by_role: dict[str, list[tuple[float, dict[str, Any]]]] = {}
    for role in CHANNEL_ORDER:
        target_hex = TARGET_CMYK_HEX[role]
        scored = []
        for s in eligible:
            fil = s.get("filament") or {}
            sim = color_similarity_percent(target_hex, fil.get("color_hex"))
            scored.append((sim, s))
        scored.sort(key=lambda item: (-item[0], -estimate_remaining_weight(item[1])))
        ranked_by_role[role] = scored

    alternatives: dict[str, list[FilamentChannel]] = {
        role: [_spool_to_channel(s, role, sim) for sim, s in ranked_by_role[role][:8]]
        for role in CHANNEL_ORDER
    }

    # Build top candidate pool per role for exact distinct assignment
    top_k = 6
    candidates_by_role: dict[str, list[Optional[tuple[float, dict[str, Any]]]]] = {}
    for role in CHANNEL_ORDER:
        top = ranked_by_role[role][:top_k]
        if len(eligible) < len(CHANNEL_ORDER):
            candidates_by_role[role] = [*top, None]
        else:
            candidates_by_role[role] = list(top)

    # Maximize sum(similarity) + same-material consistency bonus - unassigned penalty
    # Keep distinct spool IDs across all assigned channels.
    best_score = -1e18
    best_assignment: dict[str, Optional[tuple[float, dict[str, Any]]]] = {r: None for r in CHANNEL_ORDER}

    roles_list = list(CHANNEL_ORDER)
    # Try greedy material-group preference: evaluate dominant material bonus inside objective
    for combo in itertools.product(*(candidates_by_role[r] for r in roles_list)):
        used_ids: set[int] = set()
        valid = True
        raw_sim_sum = 0.0
        assigned_count = 0
        mat_counts: dict[str, int] = {}

        for item in combo:
            if item is None:
                continue
            sim, s = item
            sid = int(s["id"])
            if sid in used_ids:
                valid = False
                break
            used_ids.add(sid)
            raw_sim_sum += sim
            assigned_count += 1
            grp = _material_group((s.get("filament") or {}).get("material") or "")
            mat_counts[grp] = mat_counts.get(grp, 0) + 1

        if not valid:
            continue

        # Bonus for matching materials across CMYK channels (strongly favors e.g. all-PLA set)
        max_same_mat = max(mat_counts.values()) if mat_counts else 0
        mat_bonus = (max_same_mat - 1) * 14.0 if assigned_count > 1 else 0.0
        # Slight penalty for leaving a channel unassigned when a spool could fill it
        missing_penalty = (len(roles_list) - assigned_count) * 120.0
        total = raw_sim_sum + mat_bonus - missing_penalty

        if total > best_score:
            best_score = total
            best_assignment = {roles_list[i]: combo[i] for i in range(len(roles_list))}

    selected: dict[str, Optional[FilamentChannel]] = {}
    for role in CHANNEL_ORDER:
        choice = best_assignment.get(role)
        if choice is None:
            selected[role] = None
            warnings.append(f"No distinct spool available for {role.capitalize()}.")
        else:
            sim, s = choice
            selected[role] = _spool_to_channel(s, role, sim)
            if sim < 60.0:
                warnings.append(f"Closest {role.capitalize()} spool is only a {sim:.0f}% color match.")

    return CmykRecommendationResponse(
        selected=selected,
        alternatives=alternatives,
        warnings=warnings,
        total_spools_evaluated=len(eligible),
    )
