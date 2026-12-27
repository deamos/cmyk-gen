# CMYK-Gen Design Specification

**Date:** 2026-12-27
**Repository:** `cmyk-gen`
**License / Distribution:** Free & Open Source (self-hosted Docker web app)

---

## 1. Intent & Why

Multi-color 3D printing tools that turn standard images into CMYK 3MF files (such as closed-source web generators and paid filament-painting apps) lock users into proprietary software, slicer-specific `.3mf` dialects, or hardcoded filament bundles.

**CMYK-Gen** is a free, open-source, self-hosted web application that converts any standard image (`JPG`, `PNG`, `WEBP`, `GIF`, `BMP`, `TIFF`, `AVIF`, `HEIC`) into a **slicer-agnostic, multi-color CMYK `.3mf` file** ready for Bambu Studio, OrcaSlicer, PrusaSlicer, Cura, or any other 3MF-compliant slicer. It integrates directly with a user's **Spoolman** instance (following the exact architecture established in `bambu-spoolbridge`) to read real filament inventory and auto-select the closest matching CMYK (+ White/Base) set, while also offering built-in presets for popular filament kits like **Bambu Lab** and **Sunlu**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Universal Image Ingest:** Upload any common image format (`jpg`, `jpeg`, `png`, `webp`, `bmp`, `tiff`, `gif`, `avif`, `heic`) via drag-and-drop or file picker.
- **Spoolman Integration & Smart CMYK Selection:** Connect to a self-hosted Spoolman instance (via `SPOOLMAN_URL` env var or live Settings UI), fetch active spools and filaments, and automatically rank/select the best-matching CMYK (+ White/Base) filament set using perceptual CIE Lab color distance and material consistency, with manual override per channel.
- **Standard Filament Presets:** One-click built-in CMYK filament sets (**Bambu Lab PLA Basic CMYK**, **Sunlu PLA+ / Meta CMYK**, **Polymaker PolyLite CMYK**, **eSUN PLA+ CMYK**, plus custom user-editable colors and Transmission Distance values).
- **Interactive Sizing (X, Y, Z):** Resize the 3D print model via **draggable corner/edge handles** on the preview canvas OR **numeric inputs** for exact millimeter dimensions (`X`, `Y`, `Z` mm) and percentage scaling (`X%`, `Y%`, `Z%`), with optional X/Y aspect-ratio locking and common build-plate quick sizes.
- **Live Simulated Print Preview:** Real-time preview showing what the image → CMYK 3MF print will actually look like with the chosen filaments, layer height, and base settings, including:
  - 2D **Original vs. Simulated Print** split comparison slider with interactive corner-drag resizing.
  - 3D **Interactive Orbit / Thickness Preview** with Z-layer inspection and per-filament gram/layer breakdown.
- **Configurable Print Stack Controls:**
  - **Layer height** (mm), defaulting to **`0.08 mm`**.
  - **Base thickness** (mm), defaulting to **`0.40 mm`** (5 layers at `0.08 mm`), snapped cleanly to integer multiples of layer height.
  - **Base filament color**, selectable from the active CMYK+W/K palette, any Spoolman spool, or a custom hex color.
- **Slicer-Agnostic Generic 3MF Export:** Pure **3MF Core Specification 1.2.3** archive containing one parent assembly object referencing watertight, non-overlapping, manifold component meshes—one per distinct filament color—with standard `<basematerials>` hex colors and filament names. Imports cleanly into Bambu Studio, OrcaSlicer, PrusaSlicer, Cura, and SuperSlicer.

### Non-Goals
- Direct MQTT/Cloud printer control or slicing to G-code (users slice the exported `.3mf` in their preferred slicer).
- Deducting filament usage from Spoolman automatically (read-only Spoolman inventory consumer).
- User authentication / multi-tenant SaaS accounts (designed for trusted self-hosted / homelab deployment like `bambu-spoolbridge`).

### Anti-Goals
- **Proprietary 3MF lock-in:** Never rely on Bambu-only or Prusa-only XML metadata extensions for color assignment.
- **Non-manifold / overlapping meshes:** Never emit self-intersecting or open voxel soup that triggers slicer repair errors or multi-minute slice stalls.
- **Browser-side direct Spoolman calls:** Never force the browser to call a LAN Spoolman URL directly (avoids CORS and HTTPS→HTTP mixed-content failures).

---

## 3. Architecture & Technology Decisions

Mirrors the proven deployment and code layout of `bambu-spoolbridge`:

| Layer | Choice | Reason |
|---|---|---|
| **Backend** | Python 3.12 + FastAPI + Uvicorn + SQLAlchemy (SQLite) | Matches `bambu-spoolbridge`; fast vectorized image/mesh processing with Pillow + NumPy; clean server-side Spoolman proxy. |
| **Frontend** | React 18 + TypeScript + Vite + Tailwind CSS + Lucide + Three.js | Matches `bambu-spoolbridge` stack and dark studio aesthetic; Three.js provides smooth interactive 3D mesh/Z-thickness inspection. |
| **Image & Geometry Engine** | Pillow (`+ pillow-heif`) + NumPy | Supports all common formats (`jpg/png/webp/avif/heic/tiff/bmp/gif`); vectorized Beer-Lambert optical solver and greedy-meshed manifold 3MF writer run in milliseconds-to-seconds. |
| **Persistence** | SQLite in `DATA_DIR=/data/cmyk_gen.db` | Stores `spoolman_url`, default print settings, and custom filament presets across container restarts. |
| **Packaging** | Multi-stage `Dockerfile` (Node 22 Alpine → Python 3.12 Slim) + `docker-compose.yml` | Single hosted container on port `8080`, serving both `/api/*` and the built React SPA. |

### Spoolman Integration Pattern
- Backend exposes `/api/settings` (`GET`/`PATCH`), `/api/spoolman/health`, `/api/spoolman/spools`, `/api/spoolman/filaments`, and `/api/spoolman/recommend-cmyk`.
- `SpoolmanClient` uses `httpx.AsyncClient` against `{spoolman_url}/api/v1/...` with a 10-second cached health check and `SPOOLMAN_URL` env var fallback.
- **CMYK Auto-Selection (`cmyk_matcher.py`)**:
  - Target ideal filament colors: Cyan `#0086D6`, Magenta `#EC008C`, Yellow `#F4EE2A`, White `#FFFFFF`, Black `#1A1A1A`.
  - Scores each active (non-archived, `remaining_weight > 0` by default) spool using CIE76 Lab Delta-E similarity (`0–100%`) plus a same-material group bonus (preferring a matched PLA set over mixed PLA+ABS+PETG).
  - Solves minimum-cost distinct assignment across the 4–5 channels so no spool is assigned twice, returning match percentages and full ranked alternatives for each slot.
  - Reads optional Transmission Distance (`td` or `transmission_distance` in Spoolman filament/spool `extra` JSON) when present, falling back to calibrated color/material defaults.

### Optical CMYK Layer Engine (Ambient-Lit Subtractive Blending)
- Designed for **standard everyday viewing** (no external LED backlight or special lighting rig required).
- Models subtractive color mixing like ink on paper: ambient light enters the top surface, passes through thin translucent filament layers (`C`, `M`, `Y`, plus optional `W`/`K` for highlights and deep shadows), reflects off the underlying layers and solid base plate (`base_thickness_mm` + `base_color`), and exits back to the viewer.
- Uses two-pass Beer-Lambert / Kubelka-Munk optical attenuation per channel calibrated by each filament's sRGB hex and Transmission Distance (`TD`, mm) over the chosen `base_color`.
- Quantizes continuous layer depths into integer multiples of `layer_height_mm` (`default 0.08 mm`) up to `color_layers = max(1, round((z_mm - base_thickness_mm) / layer_height_mm))`, with optional Floyd-Steinberg dithering to eliminate color banding.

### Generic Slicer-Agnostic 3MF Format
- OPC ZIP package containing:
  - `[Content_Types].xml`
  - `_rels/.rels`
  - `3D/3dmodel.model` (Core Spec `http://schemas.microsoft.com/3dmanufacturing/core/2015/02`, `unit="millimeter"`)
  - `Metadata/thumbnail.png`
- `<resources>` defines:
  - `<basematerials id="1">` with one `<base name="<Filament Name>" displaycolor="#RRGGBB"/>` per active distinct filament.
  - One watertight manifold `<object id="N" name="<Filament Name>" type="model" pid="1" pindex="k">` per filament. If `base_color` matches an active CMYK/W filament (same hex & filament ID), base geometry merges into that filament's mesh instead of creating a duplicate extruder slot.
  - One assembly `<object id="root" type="model">` combining all filament objects via `<components>`.
- **Greedy-Meshed Voxel-Column Surface Extraction**:
  - Builds a 3D occupancy label grid `(nx, ny, nz)` where each voxel is `(pixel_size_mm × pixel_size_mm × layer_height_mm)` assigned to exactly one filament ID (guaranteeing zero overlaps).
  - Extracts only boundary faces where a filament voxel borders air or a different filament, then runs 2D greedy rectangle merging per plane slice (`±Z`, `±X`, `±Y`) to slash triangle counts by 80–95% while keeping every per-filament mesh strictly closed, watertight, and outward-wound.

---

## 4. UI Layout & Flows

```text
+---------------------------------------------------------------------------------+
| [CMYK-Gen]  [Upload Image]           [Spoolman: Connected] [Settings][Export 3MF]
+-------------------------------+-------------------------------------------------+
| LEFT CONTROL SIDEBAR (360px)  | MAIN INTERACTIVE VIEWPORT                       |
|                               |  [2D Preview & Resize] [3D Model] [Layer Stack] |
| 1. Filament Source            | +---------------------------------------------+ |
|   [Built-in Presets][Spoolman]| |          o───────────o───────────o          | |
|   Preset: [Bambu Lab CMYK v]  | |          |  Orig  <|>  Simulated |          | |
|   [C] Cyan   #0086D6  TD 3.5  | |          |    Interactive drag   |          | |
|   [M] Mag    #EC008C  TD 3.0  | |          |    corner handles     |          | |
|   [Y] Yellow #F4EE2A  TD 6.0  | |          o───────────o───────────o          | |
|   [W] White  #FFFFFF  TD 5.0  | |           120.0 mm × 90.0 mm × 2.40 mm      | |
|   (or Auto-Matched Spools %)  | +---------------------------------------------+ |
|                               |  Split Compare: [======|====]  Zoom: 100%       |
| 2. Dimensions & Scale (mm/%)  |  Quick Sizes: [100mm] [150mm] [180mm] [220mm]   |
|   Lock XY [x]  [mm | %]       | +---------------------------------------------+ |
|   X: [120.0] Y: [90.0] Z:[2.4]| | Est. Summary Bar:                           | |
|   Pixel pitch: [0.40 mm]      | | 30 layers @ 0.08mm (5 base + 25 color)      | |
|                               | | C: 4.2g | M: 3.8g | Y: 5.1g | Base(W): 9.4g | |
| 3. Layer & Base Thickness     | +---------------------------------------------+ |
|   Layer Height: [0.08] mm     |                                                 |
|   Base Thickness: [0.40] mm   |                                                 |
|    (= 5 layers, snapped)      |                                                 |
|   Base Color: [Jade White v]  |                                                 |
|    (Active / Spoolman / Hex)  |                                                 |
+-------------------------------+-------------------------------------------------+
```

### Key UX Details
- **Drag-and-Drop Corner Resizing**: Dragging any of the 4 corner handles on the 2D viewport resizes X and Y smoothly (preserving aspect ratio when locked, free-form when unlocked); dragging side edges resizes a single axis when unlocked; numeric X/Y/Z inputs and `%` scale inputs stay bidirectionally synchronized in real time.
- **Z-Axis Scaling**: Typed in `mm` or `%` (or adjusted via the 3D thickness handle), always validating `Z >= base_thickness + layer_height` and displaying the exact resulting layer count (`Base layers + Color layers = Total layers`).
- **Spoolman Drawer / Modal**: Shows connected Spoolman status, "Auto-Select Best CMYK Set" button (with match % and material filter like `PLA`), and per-channel dropdown pickers showing swatch, spool `#ID`, vendor/name, remaining grams, and Lab match score.
- **Settings Modal**: Configure `Spoolman URL`, test connection live, and view Spoolman version—matching `bambu-spoolbridge`.

---

## 5. Global Constraints

- **Python version:** `>= 3.12`
- **Node version:** `>= 20` (Docker builder `node:22-alpine`)
- **Default layer height:** `0.08 mm` (user-configurable `0.04`–`0.40 mm`)
- **Default base thickness:** `0.40 mm` (snapped to nearest integer multiple of `layer_height_mm`, minimum `0.0 mm`)
- **Supported image uploads:** `JPG`, `JPEG`, `PNG`, `WEBP`, `BMP`, `TIFF`, `GIF`, `AVIF`, `HEIC`; max upload `25 MB`
- **3MF compatibility:** Pure 3MF Core Spec `1.2.3` (`http://schemas.microsoft.com/3dmanufacturing/core/2015/02`), multi-component watertight manifold meshes with `<basematerials>`, zero slicer-proprietary extensions
- **Spoolman API:** Read-only v1 (`/api/v1/info`, `/api/v1/spool`, `/api/v1/filament`) proxied through FastAPI backend
- **Single container deployment:** Serves API + static SPA on `PORT` (default `8080`), persistent SQLite in `DATA_DIR` (default `/data`)
