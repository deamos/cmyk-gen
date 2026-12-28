# Hybrid 3D Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the 3D view to a hybrid renderer that shows an instant, lit PLA fast preview with fixed Z-slicing during edits and swaps in the exact multi-part `.3mf` meshes via `ThreeMFLoader` once changes settle.

**Architecture:** Extract pure Three.js `.3mf` scene preparation (Z-up → Y-up centering, PLA `MeshStandardMaterial` conversion with horizontal FDM layer-line bump map, clipping-plane Z-slice, and disposal) into `frontend/src/utils/threemfScene.ts`, add `fetch3mfBytes` to `frontend/src/api/client.ts`, and update `PreviewCanvas3D.tsx` to manage both `previewGroup` (lit instant preview with border aligned to `threemf_exporter.py`) and `exactMeshGroup` (debounced exact `.3mf` via existing `DebouncedPreviewController` at 500 ms). `App.tsx` passes `projectId` and `currentParams` into `PreviewCanvas3D`.

**Tech Stack:** React 18, TypeScript, Vite, Tailwind CSS, `three` `^0.170.0` (`ThreeMFLoader`, `OrbitControls`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-28-hybrid-3d-preview-design.md`

## Global Constraints

- Reuse existing `POST /api/projects/{project_id}/export.3mf` endpoint (no new backend endpoints).
- Reuse existing `DebouncedPreviewController` with a `500 ms` debounce for exact `.3mf` fetches.
- Always cancel/ignore stale in-flight `.3mf` requests using `AbortController`.
- Keep existing drag-to-resize corner pegs, build plate grid, Z-slice slider, and file drag-and-drop working.
- Align fast-preview border geometry with `threemf_exporter.py` (inside `widthMm × heightMm`, starting on top of `base_layers`).
- Dispose all Three.js geometries, materials, and textures on swaps and unmount.
- Fall back gracefully to the lit fast preview if `ThreeMFLoader` parsing or the fetch fails.

## Review Focus

- **Stale `.3mf` response after rapid edits:** An older in-flight `.3mf` fetch must be aborted and ignored so it never overwrites newer parameters.
- **No project loaded or empty `.3mf`:** When `projectId` is null or the `.3mf` contains zero meshes, no fetch runs (or fallback stays on fast preview) with zero unhandled errors.
- **Z-Slice inside base layers:** Dragging Z-Slice to `<= snappedBaseMm` must hide the color stack in fast preview and slice cleanly to only the solid base slab in exact `.3mf` mode (no top PNG pasted onto layer 1).
- **Border enabled in fast preview vs exact `.3mf`:** Both modes must share the same outer footprint (`widthMm × heightMm`) and start the border at `snappedBaseMm` so there is no visual jump when swapping.
- **WebGL / parser error resilience:** If `fetch3mfBytes` rejects or `ThreeMFLoader.parse` throws, the UI stays on the lit fast preview and surfaces a subtle fallback badge without crashing.

---

### Task 1: Add `fetch3mfBytes` and pure 3MF scene utilities

**Files:**
- Modify: `frontend/src/api/client.ts`
- Create: `frontend/src/utils/threemfScene.ts`
- Test: `frontend/src/utils/threemfScene.test.ts`

**Interfaces:**
- Produces in `frontend/src/api/client.ts`:
  - `fetch3mfBytes(projectId: string, params: PrintParameters, signal?: AbortSignal): Promise<ArrayBuffer>`
- Produces in `frontend/src/utils/threemfScene.ts`:
  - `createLayerLineBumpTexture(layerHeightMm: number, wallHeightMm?: number): THREE.CanvasTexture`
  - `applyPlaMaterialsTo3mfGroup(root: THREE.Object3D, options: { clippingPlane: THREE.Plane; bumpMap?: THREE.Texture | null }): Array<{ dispose: () => void }>`
  - `centerAndOrient3mfGroup(root: THREE.Object3D): { size: THREE.Vector3; minY: number }`
  - `disposeObject3D(root: THREE.Object3D): void`

- [ ] **Step 1: Write failing unit tests in `frontend/src/utils/threemfScene.test.ts`**

```ts
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  applyPlaMaterialsTo3mfGroup,
  centerAndOrient3mfGroup,
  disposeObject3D,
} from "./threemfScene";

describe("threemfScene", () => {
  it("orients Z-up 3MF geometry to Y-up, centers X/Z at 0, and rests min Y on 0", () => {
    const group = new THREE.Group();
    // Box in Z-up 3MF space: X [0, 100], Y [0, 80], Z [0, 2]
    const geo = new THREE.BoxGeometry(100, 80, 2);
    geo.translate(50, 40, 1);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff0000 }));
    group.add(mesh);

    const { size, minY } = centerAndOrient3mfGroup(group);
    expect(minY).toBeCloseTo(0, 4);
    expect(size.x).toBeCloseTo(100, 3);
    expect(size.y).toBeCloseTo(2, 3);
    expect(size.z).toBeCloseTo(80, 3);

    const box = new THREE.Box3().setFromObject(group);
    const center = new THREE.Vector3();
    box.getCenter(center);
    expect(center.x).toBeCloseTo(0, 4);
    expect(center.z).toBeCloseTo(0, 4);
    expect(box.min.y).toBeCloseTo(0, 4);
  });

  it("converts mesh materials to double-sided PLA MeshStandardMaterial preserving color and clippingPlane", () => {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10),
      new THREE.MeshBasicMaterial({ color: "#0086D6" })
    );
    group.add(mesh);
    const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.5);

    const disposables = applyPlaMaterialsTo3mfGroup(group, { clippingPlane: plane });
    const mat = mesh.material as THREE.MeshStandardMaterial;

    expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mat.color.getHexString().toLowerCase()).toBe("0086d6");
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.clippingPlanes).toContain(plane);
    expect(mat.roughness).toBeGreaterThanOrEqual(0.45);
    expect(mat.roughness).toBeLessThanOrEqual(0.65);
    expect(disposables.length).toBeGreaterThan(0);
  });

  it("disposes geometries and materials recursively", () => {
    const group = new THREE.Group();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial();
    const geoSpy = vi.spyOn(geo, "dispose");
    const matSpy = vi.spyOn(mat, "dispose");
    group.add(new THREE.Mesh(geo, mat));

    disposeObject3D(group);
    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `cd frontend && npx vitest run src/utils/threemfScene.test.ts`
Expected: FAIL because `./threemfScene` does not exist yet.

- [ ] **Step 3: Implement `fetch3mfBytes` in `frontend/src/api/client.ts`**

Add `fetch3mfBytes(projectId: string, params: PrintParameters, signal?: AbortSignal): Promise<ArrayBuffer>` that `POST`s JSON `params` to `/api/projects/${projectId}/export.3mf` with `signal`, throws `new Error(await parseError(resp))` if `!resp.ok`, and returns `resp.arrayBuffer()`.

- [ ] **Step 4: Implement `frontend/src/utils/threemfScene.ts`**

Implement the 4 exported functions:
- `centerAndOrient3mfGroup(root)`: rotates `root.rotation.x = -Math.PI / 2`, calls `root.updateMatrixWorld(true)`, computes `Box3`, shifts `root.position` so `center.x === 0`, `center.z === 0`, and `box.min.y === 0`, updates matrix world, and returns `{ size, minY: 0 }`.
- `createLayerLineBumpTexture(layerHeightMm, wallHeightMm = 1)`: returns a repeating vertical `THREE.CanvasTexture` (`64×64` grayscale sine/ridge gradient simulating horizontal FDM layer lines) with `wrapS = wrapT = THREE.RepeatWrapping`, scaled to `Math.max(1, wallHeightMm / Math.max(0.04, layerHeightMm))` along Y.
- `applyPlaMaterialsTo3mfGroup(root, { clippingPlane, bumpMap })`: traverses meshes in `root`, reads each original material's `color` (supporting `MeshBasicMaterial` / `MeshStandardMaterial` / `MeshPhongMaterial` / arrays), replaces it with `new THREE.MeshStandardMaterial({ color, roughness: 0.52, metalness: 0.04, side: THREE.DoubleSide, clippingPlanes: [clippingPlane], bumpMap: bumpMap ?? undefined, bumpScale: bumpMap ? 0.018 : 0 })`, disposes the replaced original material, and returns the list of created materials for cleanup.
- `disposeObject3D(root)`: traverses meshes and line objects, disposing geometries and materials (including array materials), skipping shared textures passed in externally.

- [ ] **Step 5: Run Vitest to verify tests pass**

Run: `cd frontend && npx vitest run src/utils/threemfScene.test.ts`
Expected: PASS (3 tests passing).

- [ ] **Step 6: Commit**

```bash
git add frontend/src/api/client.ts frontend/src/utils/threemfScene.ts frontend/src/utils/threemfScene.test.ts
git commit -m "feat: add 3MF byte fetcher and PLA scene utilities"
```

---

### Task 2: Upgrade `PreviewCanvas3D.tsx` to hybrid lit PLA + exact 3MF viewer

**Files:**
- Modify: `frontend/src/components/PreviewCanvas3D.tsx`
- Modify: `frontend/src/App.tsx:415-450`

**Interfaces:**
- Consumes from Task 1: `fetch3mfBytes`, `createLayerLineBumpTexture`, `applyPlaMaterialsTo3mfGroup`, `centerAndOrient3mfGroup`, `disposeObject3D`, `DebouncedPreviewController`.
- Adds props to `PreviewCanvas3DProps`:
  - `projectId: string | null`
  - `params: PrintParameters | null`

- [ ] **Step 1: Update `PreviewCanvas3D` props in `App.tsx`**

Pass `projectId={project?.project_id ?? null}` and `params={project ? currentParams : null}` to `<PreviewCanvas3D ... />`.

- [ ] **Step 2: Upgrade `PreviewCanvas3D.tsx` scene lighting, dual groups, and clipping plane**

- Enable `renderer.localClippingEnabled = true` on the `WebGLRenderer`.
- Replace ambient+single directional light with three-point PLA lighting: `HemisphereLight(0xe2e8f0, 0x0f172a, 0.95)`, warm-neutral key `DirectionalLight(0xfffbeb, 0.9)` at `(140, 220, 140)`, and cool rim `DirectionalLight(0x93c5fd, 0.45)` at `(-120, 90, -140)`.
- Maintain separate `previewGroup` (lit instant preview) and `exactMeshGroup` (loaded `ThreeMFLoader` scene), plus a persistent `clipPlaneRef` (`new THREE.Plane(new THREE.Vector3(0, -1, 0), maxTotalLayers * lh)`).
- In `previewGroup`:
  - Upgrade base, border, side walls, and top face to `MeshStandardMaterial` (`roughness: 0.52`, `metalness: 0.04`) with procedural horizontal layer-line bump texture on vertical side walls.
  - When `sliceMm <= snappedBaseMm`, render only the solid base slab (never paste the image texture onto layer 1).
  - Align the optional border geometry to `threemf_exporter.py`: inside `widthMm × heightMm`, starting at `y = snappedBaseMm`, using `Math.max(0, Math.min(borderHeightMm, maxTotalLayers * lh) - snappedBaseMm)` when sliced.
- Position corner resize pegs around `widthMm × heightMm` (matching the aligned border/3MF footprint).

- [ ] **Step 3: Add debounced exact 3MF loading and status badge / mode toggle**

- Add view mode state `renderMode: "auto" | "preview" | "exact"` (default `"auto"`) and loader state `exactStatus: "idle" | "loading" | "ready" | "error"`.
- Use `DebouncedPreviewController<{ projectId: string; params: PrintParameters; key: string }, { key: string; buffer: ArrayBuffer }>` with `500 ms` debounce calling `fetch3mfBytes`.
- On resolve, verify `result.key === latestKeyRef.current`, parse with `new ThreeMFLoader().parse(result.buffer)`, orient/center with `centerAndOrient3mfGroup`, apply PLA materials with `applyPlaMaterialsTo3mfGroup` bound to `clipPlaneRef.current`, swap into `exactMeshGroup` (disposing prior exact meshes), and set `exactStatus = "ready"`.
- On any param change, immediately show `previewGroup` (if `renderMode === "auto"`) and set `exactStatus = "loading"` when a project is loaded, so interaction stays 60fps with zero flicker.
- On `zSliceLayer` change, update `clipPlaneRef.current.constant = Math.min(maxTotalLayers * lh, zSliceLayer * lh)` immediately (no refetch needed).
- Render a compact status pill + `Auto / Preview / Exact 3MF` toggle in the `PreviewCanvas3D` header bar.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/PreviewCanvas3D.tsx frontend/src/App.tsx
git commit -m "feat: add hybrid lit PLA preview and exact 3MF mesh view"
```

---

### Task 3: Verify tests and production build

**Files:**
- None (verification only)

- [ ] **Step 1: Run all frontend unit tests**

Run: `cd frontend && npx vitest run`
Expected: PASS (all existing + new `threemfScene.test.ts` tests pass).

- [ ] **Step 2: Run TypeScript check and production Vite build**

Run: `cd frontend && npm run build`
Expected: Exit code 0 with zero TS errors and successful bundle output.
