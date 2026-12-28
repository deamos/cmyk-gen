# Hybrid 3D Preview Design (Lit PLA Stack + Exact 3MF Mesh)

**Date:** 2026-12-28  
**Status:** Draft — awaiting approval

## Intent & Why

The 3D view (`PreviewCanvas3D.tsx`) currently renders two flat boxes with an unlit `MeshBasicMaterial` image pasted on top, ignores `heights_mm` / `colors_rgb`, and only squishes box height when dragging **Z-Slice**. The user wants an accurate 3D representation of what the exported `.3mf` will actually look like when printed, without losing snappy interactive editing.

## Goals

- **Fast live feedback (60fps):** Keep instant geometry/material updates while dragging sliders, resizing corner pegs, or changing colors.
- **Realistic printed PLA look:** Replace flat unlit materials with lit `MeshStandardMaterial` (matte-satin plastic roughness, hemisphere + key + rim lighting, subtle horizontal FDM layer-line bump/normal texture on vertical walls tied to `layerHeightMm`).
- **True 1:1 3MF fidelity when settled:** After parameter changes settle (debounced, e.g. ~500 ms, and only when the 3D tab is active and a project is loaded), fetch the exact `.3mf` from `POST /api/projects/{project_id}/export.3mf` and render its real solid multi-part meshes via Three.js `ThreeMFLoader` (one mesh per color part, plus the actual base slab and border).
- **Accurate Z-Slice cutaway:** Dragging **Z-Slice** reveals the real layer structure at that height:
  - In **fast preview mode**, slicing into `base_layers` shows the solid base slab color (not the image pasted onto layer 1); slicing into the color stack shows the stacked edge strips and seam.
  - In **exact 3MF mode**, use Three.js local clipping plane (`renderer.localClippingEnabled = true`) at the snapped Z-slice height (matching Y-up scene coordinates) so the user literally slices through the solid exported parts, with a subtle indicator showing active mode (`Preview` vs `Exact 3MF` / `Loading 3MF…`).
- **Clear status badge & toggle:** Show a small unobtrusive badge in the 3D header (`Live Preview` / `Building Exact 3MF…` / `Exact 3MF`) so the user always knows which representation they are viewing, plus keep the existing drag-to-resize corner pegs and build plate intact.
- **Consistent border geometry:** Align the border preview with `threemf_exporter.py` (or fix the mismatch — see open call below).

## Non-Goals

- Changing the color-mixing solver (`solve_cmyk_layers`) or filament recipes.
- Adding HueForge-style variable-height relief to the 3MF exporter (the exporter intentionally produces flat-topped mixed-color solid parts).
- Building a full G-code toolpath simulator (no extrusion travel lines or purge tower).
- Adding a new backend endpoint (reuse the existing `/api/projects/{project_id}/export.3mf` endpoint initially).

## Anti-Goals

- Blocking the UI or causing WebGL flicker while dragging sliders or resizing corner pegs.
- Leaving stale in-flight `.3mf` downloads overwriting newer parameters (must cancel/ignore superseded requests with `AbortController`).
- Crashing if `ThreeMFLoader` fails to parse or WebGL clipping isn't available (fall back gracefully to the lit fast preview).

## Constraints

- Frontend stack: React 18, TypeScript, Vite, Tailwind, `three` `^0.170.0` (already ships `ThreeMFLoader`).
- Backend: FastAPI + existing `POST /api/projects/{project_id}/export.3mf` endpoint.
- Existing corner-drag resizing, build plate grid, Z-slice slider, and file drag-and-drop in `PreviewCanvas3D.tsx` must keep working.
- Keep all Three.js geometries, materials, and textures properly disposed when swapping between preview and exact 3MF meshes.

## Approaches Considered

1. **Realistic Lit PLA + True Layer-Stack View (frontend only):**  
   Upgrade `PreviewCanvas3D.tsx` to `MeshStandardMaterial`, procedural layer-line shading, better lighting, and fixed Z-slice. Fast (60fps), small change, but only visually approximates the exported 3MF.
2. **Render the Actual Exported 3MF Meshes only:**  
   Parse the `.3mf` via `ThreeMFLoader` and render the exact multi-part solids. True 1:1 fidelity, but too slow during continuous dragging/resizing.
3. **Hybrid — Lit Fast Preview + Debounced Exact 3MF (CHOSEN):**  
   Show the upgraded lit PLA fast preview instantaneously during any interaction, then debounce-fetch and parse the real `.3mf` in the background once settled, smoothly swapping in the exact multi-part meshes with identical PLA lighting, layer-line shading, and real Z-slice clipping. Chosen by the user for both responsiveness and 1:1 accuracy.

## Key Design Decisions

1. **Dual-layer scene graph in `PreviewCanvas3D.tsx`:**
   - Keep `previewGroup` (lit procedural base slab, color block, border, side cross-section strips) and `exactMeshGroup` (loaded `ThreeMFLoader` scene oriented Z-up → Y-up to match the build plate and centered on `(0, 0, 0)`).
   - While parameters change or a 3MF fetch is in flight, show `previewGroup` immediately (zero blank frame or flicker).
   - When the exact 3MF finishes loading for the *current* parameter hash, apply matching PLA `MeshStandardMaterial` (preserving each part's `displaycolor` sRGB color, subtle horizontal layer-line bump map on side faces, `clippingPlanes` for Z-slice) and swap visibility to `exactMeshGroup`.

2. **Debounced fetching & cancellation:**
   - Pass `projectId` and `params` into `PreviewCanvas3D` (only triggers while the 3D view is mounted/active).
   - Reuse/extend the abortable debounce pattern from `DebouncedPreviewController` with a longer debounce (~500 ms) for `/export.3mf` so rapid drags never spam backend mesh extraction.
   - Ignore/abort any response whose key no longer matches current `params`.

3. **Z-Slice accuracy:**
   - **Fast preview:** When `sliceMm <= snappedBaseMm`, hide the color stack completely so the user sees the bare solid base slab instead of a shrunken image texture.
   - **Exact 3MF:** Enable `renderer.localClippingEnabled = true` and apply a horizontal `THREE.Plane(new THREE.Vector3(0, -1, 0), sliceMm)` to all exact mesh materials (with `side: THREE.DoubleSide` so hollow interiors don't disappear when sliced).

4. **PLA lighting & procedural FDM layer lines:**
   - Use a three-point lighting setup: `HemisphereLight` (cool sky / dark slate ground fill) + warm-neutral key `DirectionalLight` + subtle rim `DirectionalLight` so edges and layer steps catch light naturally.
   - Generate a tiny reusable procedural `CanvasTexture` bump map representing horizontal FDM layer striations scaled to `layerHeightMm`, applied to vertical walls / exact mesh materials.
   - Set `roughness: 0.48–0.58`, `metalness: 0.04` on PLA materials for realistic satin filament sheen.

5. **Border preview vs export alignment (note for approval):**
   - Today, `PreviewCanvas3D.tsx` renders the border *outside* `widthMm × heightMm` starting at `y = 0`, while `threemf_exporter.py` renders the border *inside* `border_mask` starting on top of `base_layers`.
   - **Recommended call:** Align the fast preview (`previewGroup`) to match the real `.3mf` (`threemf_exporter.py`) so the instant preview and the exact 3MF match seamlessly when they swap. (Alternatively, we can update `threemf_exporter.py` to match the outward `y = 0` border if that's the print behavior you actually want.)

## Left to the Builder

- Exact roughness/light intensity tuning for best visual contrast against the `#0b1120` dark background.
- Exact `CanvasTexture` bump map resolution (e.g. `64×64` repeating vertically at `layerHeightMm` scale).
- Whether to include a manual toggle pill (`Auto / Preview / Exact 3MF`) in the header alongside the status badge.
- Unit tests for the 3MF coordinate/orientation transform helper and `AbortController` debounce lifecycle.
