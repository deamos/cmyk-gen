# CMYK-Gen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a free, open-source, self-hosted web application that converts any standard image into a slicer-agnostic, multi-color CMYK `.3mf` file with Spoolman auto-matching, built-in filament presets, interactive X/Y/Z resizing, live 2D/3D print preview, and configurable layer height, base thickness, and base color.

**Architecture:** Single-container FastAPI (Python 3.12) + React 18 / TypeScript / Tailwind / Three.js web app modeled on `bambu-spoolbridge`. The backend proxies Spoolman API v1, runs CIE Lab perceptual CMYK spool matching, executes vectorized Pillow + NumPy optical layer separation and preview simulation, and emits greedy-meshed watertight 3MF Core 1.2.3 archives with per-filament component meshes and `<basematerials>`.

**Tech Stack:** Python 3.12, FastAPI, Uvicorn, SQLAlchemy (SQLite), httpx, Pillow, pillow-heif, NumPy, pytest; React 18, TypeScript, Vite, Tailwind CSS, Lucide React, Three.js, Vitest; Docker multi-stage build.

**Spec:** `docs/superpowers/specs/2026-12-27-cmyk-gen-design.md`

## Global Constraints

- Python `>= 3.12`, Node `>= 20` (Docker builder `node:22-alpine`), single container listening on `PORT` (default `8080`), persistent SQLite DB in `DATA_DIR` (default `/data`).
- Default `layer_height_mm` is `0.08` (valid range `0.04`–`0.40`).
- Default `base_thickness_mm` is `0.40` (valid range `0.0`–`10.0`, snapped to nearest integer multiple of `layer_height_mm`).
- Supported upload formats: `JPG`, `JPEG`, `PNG`, `WEBP`, `BMP`, `TIFF`, `GIF`, `AVIF`, `HEIC`; max upload size `25 MB`; corrupted/non-image uploads return HTTP `400`.
- 3MF output uses strictly 3MF Core Specification `1.2.3` (`http://schemas.microsoft.com/3dmanufacturing/core/2015/02`, `unit="millimeter"`) with watertight manifold per-filament component meshes and `<basematerials>` — zero slicer-proprietary extensions.
- Spoolman integration is read-only (`/api/v1/info`, `/api/v1/spool`, `/api/v1/filament`), proxied server-side, configured via `SPOOLMAN_URL` env fallback or persisted SQLite setting.

## Review Focus

- **Transparent images (RGBA / palette transparency PNG, WEBP, GIF):** Must composite alpha over the chosen `base_color` rather than turning transparent pixels black or failing on 4-channel arrays (pinned in Task 4).
- **Non-divisible `base_thickness_mm` or `z_mm` too small for `base + 1 color layer`:** Must snap `base_thickness_mm` cleanly to integer multiples of `layer_height_mm` and clamp/reject invalid `z_mm` without division-by-zero or zero-layer meshes (pinned in Task 5).
- **Spoolman offline, unconfigured, or fewer than 4 spools available:** Must return structured disconnected state / partial non-duplicate matches without HTTP 500 or assigning the same spool to multiple CMYK channels (pinned in Tasks 2 & 3).
- **Base filament identical to an active CMYK/White filament, or `base_thickness_mm == 0`:** Must merge matching base + color into one single watertight component mesh and `<base>` entry (avoiding duplicate AMS slots), and still emit valid manifold geometry when `base_thickness_mm == 0` (pinned in Task 6).
- **Rapid corner-drag resizing / extreme aspect ratio images:** Backend must enforce bounded voxel grid caps without OOM; frontend must debounce preview calls and abort stale in-flight requests so older previews never overwrite newer dimensions (pinned in Tasks 5, 7, and 10).

---

## File Structure

### Backend (`backend/`)
- `backend/requirements.txt` — Python dependencies (`fastapi`, `uvicorn`, `sqlalchemy`, `pydantic`, `httpx`, `pillow`, `pillow-heif`, `numpy`, `python-multipart`, `pytest`, `pytest-asyncio`).
- `backend/app/config.py` — Environment config (`DATA_DIR`, `SPOOLMAN_URL`, `PORT`, `MAX_UPLOAD_MB`, `MAX_GRID_CELLS`, `APP_VERSION`).
- `backend/app/database.py` — SQLAlchemy engine, `SessionLocal`, `db_session`, `init_db`.
- `backend/app/models.py` — ORM tables: `AppSetting` (`key`, `value`) and `CustomPreset` (`id`, `name`, `brand`, `filaments_json`, `created_at`).
- `backend/app/schemas.py` — Pydantic request/response contracts for settings, Spoolman spools, presets, CMYK recommendations, project params, preview response, and error shapes.
- `backend/app/services/spoolman.py` — `SpoolmanClient` (`health_check`, `list_spools`, `list_filaments`), `normalize_hex_color`, `extract_transmission_distance`, `format_spool_display_name`.
- `backend/app/services/presets.py` — Built-in CMYK preset catalog (Bambu Lab, Sunlu, Polymaker, eSUN) + SQLite custom preset persistence helpers.
- `backend/app/services/cmyk_matcher.py` — CIE76 Lab color math (`color_similarity_percent`) and minimum-cost distinct CMYK(+W/K) spool auto-selector (`recommend_cmyk_set`).
- `backend/app/services/image_ingest.py` — Universal image loader/validator (`decode_and_validate_image`, `prepare_working_rgb`), RGBA compositing over `base_color`, temporary project store (`ProjectStore`).
- `backend/app/services/color_engine.py` — Ambient-lit subtractive CMYK layer solver (`solve_cmyk_layers`), layer snapping, Floyd-Steinberg dithering, simulated RGB preview PNG generator, compact 3D preview payload, and gram/layer estimator.
- `backend/app/services/threemf_exporter.py` — Greedy-meshed watertight voxel-column surface extractor + 3MF Core 1.2.3 OPC ZIP writer (`export_cmyk_3mf`) + manifoldness checker helper (`verify_mesh_manifold`).
- `backend/app/routers/settings.py` — `GET/PATCH /api/settings` with 10s cached Spoolman health.
- `backend/app/routers/spoolman.py` — `GET /api/spoolman/health`, `/spools`, `/filaments`, `POST /api/spoolman/recommend-cmyk`.
- `backend/app/routers/presets.py` — `GET/POST/DELETE /api/presets`.
- `backend/app/routers/projects.py` — `POST /api/projects` (upload), `POST /api/projects/{id}/preview`, `POST /api/projects/{id}/export.3mf`, `DELETE /api/projects/{id}`.
- `backend/app/main.py` — FastAPI app assembly, CORS, `/api/health`, static SPA fallback serving `frontend/dist`.

### Frontend (`frontend/`)
- `frontend/package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.js`, `index.html`, `src/index.css` — React 18 + Vite + Tailwind + Three.js + Vitest setup.
- `frontend/src/types/cmyk.ts` — Shared TypeScript interfaces matching backend schemas.
- `frontend/src/api/client.ts` — Typed REST client with `AbortSignal` support for preview calls and binary blob download for `.3mf`.
- `frontend/src/utils/sizing.ts` — Pure math helpers for X/Y/Z millimeter ↔ percentage conversion, aspect-ratio locking, corner/edge drag delta calculations, and `layer_height` snapping.
- `frontend/src/components/TopBar.tsx` — App header, image upload trigger, Spoolman status pill, Settings button, and primary `Export 3MF` button.
- `frontend/src/components/SettingsModal.tsx` — Spoolman URL editor + live connection test + version badge (matching `bambu-spoolbridge`).
- `frontend/src/components/FilamentPanel.tsx` — Source toggle (Built-in Presets vs. Spoolman), Auto-Match CMYK button with material filter & match % badges, per-channel swatch/TD editor and Spoolman dropdown override.
- `frontend/src/components/PrintStackPanel.tsx` — Layer height selector (default `0.08 mm`), Base thickness slider/input (snapped layer count readout), and Base color picker (Active filament / Spoolman spool / Custom hex).
- `frontend/src/components/DimensionsPanel.tsx` — `mm` / `%` toggle, X/Y/Z numeric inputs, X/Y aspect lock, pixel pitch control, and quick build-plate presets.
- `frontend/src/components/PreviewCanvas2D.tsx` — Interactive 2D viewport with drag-and-drop image upload zone, draggable 4-corner & 4-edge resize handles, Original vs. Simulated Print split comparison slider, and live millimeter rulers.
- `frontend/src/components/PreviewCanvas3D.tsx` — Three.js orbit/zoom 3D mesh & Z-thickness preview with base-vs-color layer stack visualization and Z-layer scrubber.
- `frontend/src/components/StatsBar.tsx` — Bottom readout bar showing total/base/color layer counts, physical dimensions, estimated filament grams per channel, and triangle/export readiness.
- `frontend/src/App.tsx` — Main workspace orchestrator with debounced `AbortController` preview sync.

### Deployment & Repo Root
- `Dockerfile`, `docker-compose.yml`, `docker-entrypoint.sh`, `.dockerignore`, `.gitignore`, `.env.example`, `version`, `README.md`.

---

## Tasks

### Task 1: Backend Scaffold, Configuration, SQLite DB & Health Endpoint

**Files:**
- Create: `backend/requirements.txt`, `backend/app/__init__.py`, `backend/app/config.py`, `backend/app/database.py`, `backend/app/models.py`, `backend/app/schemas.py`, `backend/app/main.py`, `.gitignore`, `version`
- Test: `backend/tests/__init__.py`, `backend/tests/test_health_and_db.py`

**Interfaces:**
- Produces:
  - `Settings` singleton `settings` in `backend/app/config.py` (`data_dir`, `db_path`, `default_spoolman_url`, `max_upload_mb=25`, `max_grid_cells=160000`, `port=8080`, `app_version`)
  - `init_db()`, `get_db()`, `db_session()` in `backend/app/database.py`
  - ORM models `AppSetting(key: str, value: str)` and `CustomPreset(id: int, name: str, brand: str, filaments_json: str, created_at: datetime)` in `backend/app/models.py`
  - FastAPI `app` in `backend/app/main.py` with `GET /api/health` returning `{"status": "ok", "service": "cmyk-gen", "version": str}`

- [ ] **Step 1: Write the failing test**

Create `backend/tests/test_health_and_db.py`:
```python
from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.database import init_db, db_session
from backend.app.models import AppSetting

def test_health_endpoint_returns_ok():
    with TestClient(app) as client:
        resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "cmyk-gen"

def test_app_setting_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    init_db(db_url=f"sqlite:///{tmp_path / 'test.db'}")
    with db_session() as db:
        db.merge(AppSetting(key="spoolman_url", value="http://spoolman:7912"))
    with db_session() as db:
        row = db.get(AppSetting, "spoolman_url")
        assert row is not None and row.value == "http://spoolman:7912"
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_health_and_db.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'backend.app'`)

- [ ] **Step 3: Implement scaffold, config, database, models, schemas, and minimal `main.py`**

Create `backend/requirements.txt` pinning FastAPI, Uvicorn, SQLAlchemy, Pydantic v2, httpx, Pillow, pillow-heif, NumPy, python-multipart, pytest, pytest-asyncio. Implement `config.py`, `database.py` (with re-bindable `init_db(db_url: str | None = None)` for isolated tests), `models.py`, base `schemas.py`, `main.py`, `version` (`0.1.0`), and `.gitignore`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/test_health_and_db.py -v`
Expected: PASS (2 passed)

- [ ] **Step 5: Commit**

```bash
git add backend/ .gitignore version
git commit -m "feat: scaffold FastAPI backend, SQLite settings DB, and health endpoint"
```

---

### Task 2: Spoolman Async Proxy Client & Settings / Spoolman Routers

**Files:**
- Create: `backend/app/services/__init__.py`, `backend/app/services/spoolman.py`, `backend/app/routers/__init__.py`, `backend/app/routers/deps.py`, `backend/app/routers/settings.py`, `backend/app/routers/spoolman.py`
- Modify: `backend/app/schemas.py`, `backend/app/main.py`
- Test: `backend/tests/test_spoolman_proxy.py`

**Interfaces:**
- Consumes: `db_session`, `get_db`, `AppSetting`, `settings.default_spoolman_url` (Task 1)
- Produces:
  - `normalize_hex_color(raw: str | None) -> str`
  - `extract_transmission_distance(spool: dict, fallback_td: float) -> float` (checks `extra.td` and `extra.transmission_distance` on spool & filament)
  - `format_spool_display_name(spool: dict) -> str`
  - `SpoolmanClient(base_url: str, timeout: float = 10.0)` with async `health_check() -> dict`, `list_spools(allow_archived: bool = False) -> list[dict]`, `list_filaments() -> list[dict]`
  - Routes: `GET/PATCH /api/settings`, `GET /api/spoolman/health`, `GET /api/spoolman/spools`, `GET /api/spoolman/filaments`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_spoolman_proxy.py` covering:
- `test_normalize_hex_color_handles_6_8_char_and_invalid` (`"0086d6ff"` -> `"#0086D6"`, `None` -> `"#64748B"`).
- `test_extract_td_reads_json_encoded_spoolman_extra` (`extra={"td": "3.2"}` or `extra={"transmission_distance": "\"4.5\""}` -> float; missing -> fallback).
- `test_settings_get_and_patch_persists_url_and_reports_offline_gracefully` (PATCH `spoolman_url` to unreachable URL returns `200` with `spoolman_connected=False`, not `500` — pins Review Focus #3).
- `test_spoolman_spools_enriches_fields_and_returns_502_when_unreachable` (mock `httpx.AsyncClient` for valid payload returning `id`, `display_name`, `vendor`, `material`, `color_hex`, `remaining_weight`, `density`, `transmission_distance`, and `httpx.ConnectError` returning `502`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_spoolman_proxy.py -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `spoolman.py`, `deps.py`, `settings.py`, `spoolman.py` router, and register in `main.py`**

Follow `bambu-spoolbridge` conventions: 10s monotonic health cache in `settings.py` invalidated on `PATCH`, read-only `/api/v1/info`, `/api/v1/spool`, `/api/v1/filament` calls, and clean 502 error handling when Spoolman is unreachable.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/test_spoolman_proxy.py -v`
Expected: PASS (4 passed)

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/spoolman.py backend/app/routers/ backend/app/schemas.py backend/app/main.py backend/tests/test_spoolman_proxy.py
git commit -m "feat: add Spoolman v1 proxy client, settings persistence, and inventory endpoints"
```

---

### Task 3: Standard Filament Presets & Perceptual Spoolman CMYK Auto-Matcher

**Files:**
- Create: `backend/app/services/presets.py`, `backend/app/services/cmyk_matcher.py`, `backend/app/routers/presets.py`
- Modify: `backend/app/routers/spoolman.py`, `backend/app/schemas.py`, `backend/app/main.py`
- Test: `backend/tests/test_presets_and_matcher.py`

**Interfaces:**
- Consumes: `normalize_hex_color`, `extract_transmission_distance`, `format_spool_display_name`, `SpoolmanClient` (Task 2); `CustomPreset` (Task 1)
- Produces:
  - `FilamentChannel` Pydantic schema (`role: Literal["cyan","magenta","yellow","white","black","base"]`, `name: str`, `vendor: str`, `material: str`, `color_hex: str`, `transmission_distance: float`, `density: float = 1.24`, `spool_id: int | None = None`, `match_score: float | None = None`)
  - `FilamentPreset` schema (`id: str`, `name: str`, `brand: str`, `builtin: bool`, `channels: dict[str, FilamentChannel]`)
  - `list_all_presets(db) -> list[FilamentPreset]`, `get_preset_by_id(db, preset_id: str) -> FilamentPreset | None`
  - `color_similarity_percent(hex_a: str, hex_b: str) -> float`
  - `recommend_cmyk_set(spools: list[dict], material_filter: str | None = None, include_empty: bool = False) -> CmykRecommendationResponse`
  - Routes: `GET/POST/DELETE /api/presets`, `POST /api/spoolman/recommend-cmyk`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_presets_and_matcher.py` covering:
- `test_builtin_presets_include_bambu_and_sunlu_with_valid_cmykw_channels` (asserts `"bambu-pla-basic-cmyk"` and `"sunlu-pla-cmyk"` exist with `cyan`, `magenta`, `yellow`, `white`, `black` channels and positive TD values).
- `test_custom_preset_crud_lifecycle` (`POST /api/presets` -> `GET /api/presets` includes it -> `DELETE /api/presets/{id}` removes it; deleting a builtin returns `400`).
- `test_recommend_cmyk_selects_distinct_best_spools_preferring_same_material` (given 8 mock spools with PLA CMYK+W and a closer ABS Cyan, verifies distinct spool IDs across C/M/Y/W/K and material-consistency bonus).
- `test_recommend_cmyk_handles_fewer_than_4_spools_without_duplicating` (pins Review Focus #3: given only 2 spools, assigns each spool to at most one channel and leaves remaining channels `None` with clear `warnings` list).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_presets_and_matcher.py -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `presets.py`, `cmyk_matcher.py`, `presets.py` router, and `POST /api/spoolman/recommend-cmyk`**

Include curated built-in presets for **Bambu Lab PLA Basic CMYK**, **Sunlu PLA+ / Meta CMYK**, **Polymaker PolyLite PLA CMYK**, and **eSUN PLA+ CMYK**. Implement CIE76 Lab Delta-E matching and exact minimum-cost assignment (exhaustive/Hungarian over top candidates for the 5 channels) so no spool is ever duplicated across channels, with an optional `material_filter` (e.g., `"PLA"`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/test_presets_and_matcher.py -v`
Expected: PASS (4 passed)

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/presets.py backend/app/services/cmyk_matcher.py backend/app/routers/presets.py backend/app/routers/spoolman.py backend/app/schemas.py backend/app/main.py backend/tests/test_presets_and_matcher.py
git commit -m "feat: add Bambu/Sunlu filament presets and CIE Lab Spoolman CMYK auto-matcher"
```

---

### Task 4: Universal Image Ingest, Validation & RGBA Compositing

**Files:**
- Create: `backend/app/services/image_ingest.py`
- Test: `backend/tests/test_image_ingest.py`

**Interfaces:**
- Consumes: `settings.data_dir`, `settings.max_upload_mb` (Task 1); `normalize_hex_color` (Task 2)
- Produces:
  - `ImageMetadata` dataclass (`project_id: str`, `filename: str`, `format: str`, `width_px: int`, `height_px: int`, `has_alpha: bool`, `aspect_ratio: float`)
  - `ProjectStore(base_dir: Path)` with `save_upload(filename: str, data: bytes) -> ImageMetadata`, `get_image(project_id: str) -> Image.Image`, `get_metadata(project_id: str) -> ImageMetadata`, `delete(project_id: str) -> None`
  - `prepare_working_rgb(img: Image.Image, target_w: int, target_h: int, background_hex: str) -> np.ndarray` (returns `uint8` array of shape `(target_h, target_w, 3)`)

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_image_ingest.py` covering:
- `test_accepts_jpg_png_webp_bmp_tiff_gif` (generates in-memory valid images in each format, verifies `save_upload` succeeds and returns accurate pixel dimensions).
- `test_rejects_corrupt_bytes_and_oversized_upload` (corrupt bytes raise `InvalidImageError`; bytes exceeding `max_upload_mb` raise `ImageTooLargeError`).
- `test_rgba_and_palette_transparency_composite_over_base_color` (pins Review Focus #1: transparent PNG pixel `(0,0,0,0)` composited with `background_hex="#FFFFFF"` yields `[255, 255, 255]`, and with `"#1A1A1A"` yields `[26, 26, 26]`, never crashing or turning black).
- `test_exif_orientation_transposed_on_ingest` (verifies rotated JPEG EXIF tag is normalized cleanly via `ImageOps.exif_transpose`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_image_ingest.py -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `backend/app/services/image_ingest.py`**

Register `pillow_heif.register_heif_opener()` (with safe graceful fallback if optional native codec is absent), enforce `Image.MAX_IMAGE_PIXELS` decompression-bomb limit and `max_upload_mb`, handle animated GIF first frame, transpose EXIF orientation, and store normalized RGBA PNG + metadata JSON under `DATA_DIR/projects/{project_id}/`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/test_image_ingest.py -v`
Expected: PASS (4 passed)

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/image_ingest.py backend/tests/test_image_ingest.py
git commit -m "feat: add universal image ingest, validation, and RGBA base-color compositing"
```

---

### Task 5: Optical CMYK Layer Solver & Simulated Print Preview Engine

**Files:**
- Create: `backend/app/services/color_engine.py`
- Modify: `backend/app/schemas.py`
- Test: `backend/tests/test_color_engine.py`

**Interfaces:**
- Consumes: `prepare_working_rgb` (Task 4); `FilamentChannel` (Task 3); `settings.max_grid_cells` (Task 1)
- Produces:
  - `PrintParameters` Pydantic schema:
    - `width_mm: float` (`10.0`–`500.0`)
    - `height_mm: float` (`10.0`–`500.0`)
    - `total_thickness_mm: float = 2.40`
    - `layer_height_mm: float = 0.08` (`0.04`–`0.40`)
    - `base_thickness_mm: float = 0.40` (`0.0`–`10.0`)
    - `pixel_size_mm: float = 0.40` (`0.20`–`2.00`)
    - `dither: bool = True`
    - `filaments: dict[str, FilamentChannel]` (`cyan`, `magenta`, `yellow`, `white`, optional `black`)
    - `base_filament: FilamentChannel`
  - `SolvedLayerStack` dataclass:
    - `grid_w: int`, `grid_h: int`, `voxel_xy_mm: float`, `layer_height_mm: float`
    - `base_layers: int`, `color_layers: int`, `total_layers: int`
    - `snapped_base_mm: float`, `snapped_total_mm: float`
    - `channel_order: list[FilamentChannel]` (ordered bottom-to-top, deduplicating base when identical to an active filament)
    - `layer_counts: np.ndarray` (`int16` shape `(grid_h, grid_w, num_color_channels)`)
    - `simulated_rgb: np.ndarray` (`uint8` shape `(grid_h, grid_w, 3)`)
    - `filament_estimates: list[FilamentUsageEstimate]` (`name`, `role`, `color_hex`, `volume_mm3`, `grams`, `layer_count`)
  - `snap_print_stack(total_thickness_mm, base_thickness_mm, layer_height_mm) -> tuple[int, int, float, float]`
  - `solve_cmyk_layers(img: Image.Image, params: PrintParameters) -> SolvedLayerStack`
  - `render_preview_png(stack: SolvedLayerStack) -> bytes`
  - `build_3d_preview_grid(stack: SolvedLayerStack, max_dim: int = 96) -> dict`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_color_engine.py` covering:
- `test_snap_print_stack_snaps_base_and_enforces_minimum_one_color_layer` (pins Review Focus #2: `layer_height=0.08`, `base=0.50` snaps to `6` layers = `0.48 mm`; `total=0.40` with `base=0.40` clamps to `base + 1 color layer = 0.48 mm`; `base=0.0` yields `base_layers=0`).
- `test_cmyk_solver_maps_pure_cyan_magenta_yellow_white_correctly` (4-quadrant test image of pure C/M/Y/W produces dominant Cyan layers in C quadrant, Magenta in M, Yellow in Y, and zero CMY ink in White quadrant; simulated RGB stays close to input).
- `test_cmyk_solver_uses_black_or_cmy_blend_for_deep_shadows_over_base` (dark quadrant increases shadow attenuation accurately and respects the chosen `base_filament` color).
- `test_extreme_aspect_ratio_and_large_dimensions_respect_max_grid_cells` (pins Review Focus #5: `500 mm × 500 mm` at `0.20 mm` pixel pitch automatically scales `voxel_xy_mm` so `grid_w * grid_h <= settings.max_grid_cells` without OOM).
- `test_filament_estimates_reflect_base_thickness_and_density` (increasing `base_thickness_mm` from `0.40` to `0.80` doubles base filament grams accurately using `volume_mm3 * density / 1000`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_color_engine.py -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `backend/app/services/color_engine.py`**

Implement vectorized ambient-lit subtractive CMYK optical blending (two-pass Beer-Lambert / Kubelka-Munk reflectance calibrated by each filament's sRGB hex and Transmission Distance over `base_filament`). Solve per-pixel integer layer counts in `(0 .. max_channel_layers)` with optional Floyd-Steinberg error diffusion in linear RGB/Lab space, compute exact simulated RGB preview from the quantized layer stack, and produce downsampled 3D height/color grid + per-filament gram estimates.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/test_color_engine.py -v`
Expected: PASS (5 passed)

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/color_engine.py backend/app/schemas.py backend/tests/test_color_engine.py
git commit -m "feat: add ambient-lit subtractive CMYK layer solver and preview renderer"
```

---

### Task 6: Generic Slicer-Agnostic Greedy-Meshed 3MF Exporter

**Files:**
- Create: `backend/app/services/threemf_exporter.py`
- Test: `backend/tests/test_threemf_exporter.py`

**Interfaces:**
- Consumes: `SolvedLayerStack`, `render_preview_png` (Task 5)
- Produces:
  - `export_cmyk_3mf(stack: SolvedLayerStack, title: str = "CMYK-Gen Print") -> bytes`
  - `verify_mesh_manifold(vertices: np.ndarray, triangles: np.ndarray) -> tuple[bool, str]` (verifies every directed half-edge `(u, v)` has an exact twin `(v, u)` and positive signed volume — closed, watertight, outward-wound)

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_threemf_exporter.py` covering:
- `test_export_produces_valid_core_3mf_opc_archive` (opens returned bytes with `zipfile.ZipFile`; asserts `[Content_Types].xml`, `_rels/.rels`, `3D/3dmodel.model`, `Metadata/thumbnail.png`; parses XML with `xml.etree.ElementTree`, verifies Core 1.2.3 namespace, `unit="millimeter"`, `<basematerials id="1">`, per-filament component `<object>`s, root assembly `<components>`, and `<build><item .../></build>` with zero Bambu/Prusa proprietary XML namespaces).
- `test_every_exported_filament_mesh_is_watertight_manifold_and_bounded` (runs `verify_mesh_manifold` on every `<mesh>` in `3D/3dmodel.model`; asserts bounding box matches `(width_mm, height_mm, snapped_total_mm)` within `1e-4 mm`).
- `test_matching_base_and_white_filament_merge_into_single_material_slot` (pins Review Focus #4: when `base_filament` matches active `white` hex & name, `<basematerials>` has no duplicate White entry and base + white geometry share one single component mesh).
- `test_distinct_base_color_gets_dedicated_component_and_zero_base_thickness_works` (pins Review Focus #4: custom Black base `#000000` with CMY+W creates a distinct `"Base"` component; `base_thickness_mm == 0` still outputs valid watertight CMY meshes).
- `test_greedy_meshing_reduces_triangle_count_on_uniform_regions` (uniform 20×20 base slab emits 12 triangles, not `20*20*12 = 4800`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_threemf_exporter.py -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `backend/app/services/threemf_exporter.py`**

Build a 3D integer filament-ID grid `(nz, grid_h, grid_w)` from `SolvedLayerStack` (base layers `0..base_layers-1` assigned to base filament index; color layers stacked contiguously per pixel column so each filament's volume is strictly non-overlapping). For each distinct filament ID present in the grid, extract exposed boundary faces along `±Z`, `±Y`, `±X` and merge adjacent coplanar faces via 2D greedy rectangle meshing into deduplicated vertex + outward-wound triangle arrays. Serialize into standard 3MF Core 1.2.3 XML + OPC ZIP with thumbnail.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/test_threemf_exporter.py -v`
Expected: PASS (5 passed)

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/threemf_exporter.py backend/tests/test_threemf_exporter.py
git commit -m "feat: add greedy-meshed watertight generic 3MF Core 1.2.3 exporter"
```

---

### Task 7: Projects Upload, Preview & 3MF Export API Router

**Files:**
- Create: `backend/app/routers/projects.py`
- Modify: `backend/app/main.py`, `backend/app/schemas.py`
- Test: `backend/tests/test_projects_api.py`

**Interfaces:**
- Consumes: `ProjectStore` (Task 4), `solve_cmyk_layers`, `render_preview_png`, `build_3d_preview_grid` (Task 5), `export_cmyk_3mf` (Task 6)
- Produces:
  - `POST /api/projects` (multipart `file` upload -> `201` with `project_id`, `filename`, `width_px`, `height_px`, `aspect_ratio`, `has_alpha`, `original_url`)
  - `GET /api/projects/{project_id}/original` (serves normalized original PNG for UI before/after split view)
  - `POST /api/projects/{project_id}/preview` (JSON `PrintParameters` -> returns `preview_data_url`, `snapped_base_mm`, `snapped_total_mm`, `base_layers`, `color_layers`, `total_layers`, `grid_w`, `grid_h`, `voxel_xy_mm`, `filament_estimates`, `preview_3d`)
  - `POST /api/projects/{project_id}/export.3mf` (JSON `PrintParameters` -> `application/vnd.ms-package.3dmanufacturing-3dmodel+xml` download with `Content-Disposition: attachment; filename="<stem>-cmyk.3mf"`)
  - `DELETE /api/projects/{project_id}`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_projects_api.py` covering end-to-end API flow:
- `test_upload_preview_and_export_3mf_roundtrip` (uploads PNG -> receives `project_id` -> calls `/preview` with `layer_height_mm=0.08`, `base_thickness_mm=0.40`, Bambu preset -> asserts `base_layers == 5` and non-empty `preview_data_url` + `preview_3d` -> calls `/export.3mf` -> asserts `200`, valid ZIP with `3D/3dmodel.model`).
- `test_upload_invalid_file_returns_400_and_unknown_project_returns_404`.
- `test_preview_with_custom_base_color_and_non_divisible_base_snaps_cleanly`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest backend/tests/test_projects_api.py -v`
Expected: FAIL (`404 Not Found`)

- [ ] **Step 3: Implement `backend/app/routers/projects.py` and wire into `backend/app/main.py`**

Run CPU-bound NumPy preview and 3MF generation inside `asyncio.to_thread(...)` so FastAPI's event loop stays responsive during concurrent requests.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest backend/tests/ -v`
Expected: PASS (all backend test suites green)

- [ ] **Step 5: Commit**

```bash
git add backend/app/routers/projects.py backend/app/main.py backend/app/schemas.py backend/tests/test_projects_api.py
git commit -m "feat: add project upload, live CMYK preview, and 3MF export API endpoints"
```

---

### Task 8: Frontend Scaffold, Types, API Client, App Shell & Settings Modal

**Files:**
- Create: `frontend/package.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/tailwind.config.js`, `frontend/postcss.config.js`, `frontend/index.html`, `frontend/src/index.css`, `frontend/src/main.tsx`, `frontend/src/types/cmyk.ts`, `frontend/src/api/client.ts`, `frontend/src/components/TopBar.tsx`, `frontend/src/components/SettingsModal.tsx`, `frontend/src/App.tsx`
- Test: `frontend/src/utils/sizing.ts`, `frontend/src/utils/sizing.test.ts`

**Interfaces:**
- Consumes: Backend REST endpoints from Tasks 1, 2, 3, and 7
- Produces:
  - TypeScript domain types in `frontend/src/types/cmyk.ts`
  - Typed API functions in `frontend/src/api/client.ts` (`getSettings`, `updateSettings`, `listPresets`, `listSpoolmanSpools`, `recommendCmykFromSpoolman`, `uploadProjectImage`, `fetchPreview(projectId, params, signal?: AbortSignal)`, `download3mf(projectId, params, filename)`)
  - Pure resize/scale math in `frontend/src/utils/sizing.ts`: `mmToScalePct`, `scalePctToMm`, `applyCornerDragDelta`, `snapToLayerHeight`, `clampTotalThickness`

- [ ] **Step 1: Write the failing unit tests for sizing math**

Create `frontend/package.json` (React 18, TypeScript, Vite, Tailwind, lucide-react, three, `@types/three`, vitest) and `frontend/src/utils/sizing.test.ts` testing:
- `applyCornerDragDelta` with locked aspect ratio preserves `width / height` across all 4 corners (`nw`, `ne`, `sw`, `se`) and clamps to `[10, 500]` mm.
- `applyCornerDragDelta` with unlocked aspect ratio stretches X and Y independently.
- `mmToScalePct` / `scalePctToMm` roundtrip for X, Y, Z.
- `snapToLayerHeight(0.50, 0.08)` -> `{ snappedMm: 0.48, layers: 6 }` and `clampTotalThickness(0.32, 0.40, 0.08)` -> `0.48`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend; npm install; npm test -- --run`
Expected: FAIL (`Cannot find module './sizing'`)

- [ ] **Step 3: Implement `sizing.ts`, `types/cmyk.ts`, `api/client.ts`, `TopBar.tsx`, `SettingsModal.tsx`, and dark-studio `App.tsx` shell**

Match `bambu-spoolbridge`'s sleek dark slate aesthetic (`bg-slate-950`, `bg-slate-900`, `border-slate-800`, emerald/cyan status badges), Vite dev proxy `/api` -> `http://127.0.0.1:8080`, and `SettingsModal` allowing live Spoolman URL edits with instant connected/version indicator.

- [ ] **Step 4: Run tests and TypeScript check**

Run: `cd frontend; npm test -- --run; npx tsc --noEmit`
Expected: PASS (0 TS errors, all Vitest assertions pass)

- [ ] **Step 5: Commit**

```bash
git add frontend/
git commit -m "feat: scaffold React + Vite + Tailwind frontend, sizing math, API client, and Spoolman settings"
```

---

### Task 9: Filament Source Selector, Spoolman Auto-Match & Print Stack Controls

**Files:**
- Create: `frontend/src/components/FilamentPanel.tsx`, `frontend/src/components/PrintStackPanel.tsx`, `frontend/src/components/DimensionsPanel.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/components/FilamentPanel.test.tsx` (Vitest + Testing Library or pure state helpers)

**Interfaces:**
- Consumes: `FilamentPreset`, `FilamentChannel`, `SpoolmanSpool`, `CmykRecommendationResponse` (Task 8)
- Produces:
  - `FilamentPanel` props: source mode (`"preset" | "spoolman"`), built-in/custom preset dropdown (Bambu Lab, Sunlu, Polymaker, eSUN), Spoolman "Auto-Match Best CMYK" button + material filter + per-channel spool dropdown override showing swatch, `#ID`, remaining grams, Lab match %, and editable TD/hex.
  - `PrintStackPanel` props: `layerHeightMm` (default `0.08` + quick chips `0.04/0.08/0.12/0.16/0.20`), `baseThicknessMm` (default `0.40` + snapped layer count badge), `baseFilament` selector (pick from Active CMYK+W filament, any Spoolman spool, or Custom Hex color).
  - `DimensionsPanel` props: `mm | %` mode switch, `lockAspectXY`, `X`, `Y`, `Z` inputs, `pixelSizeMm`, and quick plate size buttons (`100mm`, `150mm`, `180mm`, `220mm`, `256mm`).

- [ ] **Step 1: Write failing tests for preset/Spoolman state transitions and base-color switching**

Verify selecting `"sunlu-pla-cmyk"` updates all channels + default base filament; switching to Spoolman mode with disconnected state shows a prompt linking to Settings instead of crashing; changing `layerHeightMm` snaps `baseThicknessMm` readout and clamps `totalThicknessMm`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend; npm test -- --run`
Expected: FAIL

- [ ] **Step 3: Implement `FilamentPanel.tsx`, `PrintStackPanel.tsx`, `DimensionsPanel.tsx`, and wire into `App.tsx`**

- [ ] **Step 4: Run tests and build check**

Run: `cd frontend; npm test -- --run; npm run build`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/
git commit -m "feat: add filament presets, Spoolman CMYK matcher UI, dimensions, and layer/base controls"
```

---

### Task 10: Interactive 2D Preview Canvas (Corner Drag Resize + Before/After Split)

**Files:**
- Create: `frontend/src/components/PreviewCanvas2D.tsx`, `frontend/src/components/StatsBar.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/utils/previewSync.ts`, `frontend/src/utils/previewSync.test.ts`

**Interfaces:**
- Consumes: `applyCornerDragDelta` (Task 8), `fetchPreview` with `AbortSignal` (Task 8)
- Produces:
  - `PreviewCanvas2D`: drag-and-drop file upload zone (when empty or replacing image), interactive bounding frame with 4 corner handles (proportional when locked) + 4 edge handles (single-axis when unlocked), live millimeter dimension callouts (`X mm × Y mm`), Original vs. Simulated Print draggable split curtain, and zoom/fit controls.
  - `DebouncedPreviewController` in `frontend/src/utils/previewSync.ts` (200 ms debounce + `AbortController` cancelling previous in-flight preview request on every slider/drag change — pins Review Focus #5).
  - `StatsBar`: layer breakdown (`Base + Color = Total @ 0.08mm`), per-filament swatch & estimated grams, and grid resolution readout.

- [ ] **Step 1: Write the failing test for debounced AbortController preview sync**

In `frontend/src/utils/previewSync.test.ts`, trigger 3 rapid parameter updates within 100 ms; assert only 1 request fires, and triggering a 4th update while request #1 is pending aborts signal #1 and ignores its late resolution.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend; npm test -- --run`
Expected: FAIL

- [ ] **Step 3: Implement `previewSync.ts`, `PreviewCanvas2D.tsx`, `StatsBar.tsx`, and wire live preview sync into `App.tsx`**

- [ ] **Step 4: Run tests and build check**

Run: `cd frontend; npm test -- --run; npm run build`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add frontend/src/
git commit -m "feat: add interactive 2D preview canvas with corner-drag resizing and split comparison"
```

---

### Task 11: Interactive 3D Mesh / Layer-Stack Preview, 3MF Export & Docker Packaging

**Files:**
- Create: `frontend/src/components/PreviewCanvas3D.tsx`, `Dockerfile`, `docker-compose.yml`, `docker-entrypoint.sh`, `.dockerignore`, `.env.example`, `README.md`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- Consumes: `preview_3d` grid payload (`grid_w`, `grid_h`, `width_mm`, `height_mm`, `snapped_base_mm`, `snapped_total_mm`, `heights_mm`, `colors_rgb`, `base_color_hex`) from Task 7; `download3mf` from Task 8
- Produces:
  - `PreviewCanvas3D`: Three.js WebGL interactive orbit/zoom preview rendering the physical base slab in `base_color_hex` plus the stacked CMYK surface layers in `colors_rgb`, with a Z-layer cross-section scrubber slider under neutral studio lighting.
  - Production multi-stage `Dockerfile` (Node 22 Alpine builds `frontend/dist`; Python 3.12 Slim serves FastAPI + SPA on `:8080`, non-root user, `HEALTHCHECK` on `/api/health`) and `docker-compose.yml` matching `bambu-spoolbridge`.

- [ ] **Step 1: Implement `PreviewCanvas3D.tsx` and wire 2D / 3D tab switch + Export `.3mf` loading/download state in `App.tsx`**

Include clean WebGL geometry/material disposal on unmount and graceful canvas fallback message if WebGL is unavailable.

- [ ] **Step 2: Add `Dockerfile`, `docker-compose.yml`, `docker-entrypoint.sh`, `.dockerignore`, `.env.example`, and `README.md`**

- [ ] **Step 3: Run full test suite and production frontend build**

Run: `pytest backend/tests -v`
Run: `cd frontend; npm test -- --run; npm run build`
Expected: All backend + frontend tests pass and `frontend/dist/index.html` builds cleanly.

- [ ] **Step 4: Verify single-container FastAPI serves built SPA + API end-to-end**

Start `uvicorn backend.app.main:app --port 8080` (or `docker build`), verify `GET /` serves the SPA, `GET /api/health` returns `200`, and uploading a sample image + previewing + exporting `.3mf` succeeds cleanly.

- [ ] **Step 5: Commit**

```bash
git add frontend/ Dockerfile docker-compose.yml docker-entrypoint.sh .dockerignore .env.example README.md
git commit -m "feat: add 3D Three.js layer preview and production Docker packaging"
```

---

## Self-Review Checklist

- **Spec coverage:** Every requirement in the spec (any-format image ingest, Spoolman proxy & auto-CMYK matching, Bambu/Sunlu/Polymaker/eSUN presets, drag-corner + numeric X/Y/Z mm/% resizing, 2D split + 3D interactive preview, configurable layer height default `0.08 mm`, configurable base thickness & base color, generic slicer-agnostic Core 1.2.3 3MF export, single-container Docker deployment) maps cleanly to Tasks 1–11.
- **Type consistency:** `PrintParameters`, `FilamentChannel`, `SolvedLayerStack`, `SpoolmanClient`, and `PreviewCanvas2D/3D` interfaces match across producer/consumer tasks.
- **Review Focus coverage:** All 5 failure modes are explicitly pinned by named tests in Tasks 2, 3, 4, 5, 6, 7, and 10.
