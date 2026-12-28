import * as THREE from "three";

export interface PlaMaterialOptions {
  clippingPlane: THREE.Plane;
  bumpMap?: THREE.Texture | null;
  layerHeightMm?: number;
  wallHeightMm?: number;
}

export interface Cached3mfEntry {
  key: string;
  buffer: ArrayBuffer;
  group?: THREE.Group;
  disposables?: Array<{ dispose: () => void }>;
}

let cached3mfEntry: Cached3mfEntry | null = null;

function disposeCachedEntry(entry: Cached3mfEntry | null): void {
  if (!entry) return;
  if (entry.group) disposeObject3D(entry.group);
  entry.disposables?.forEach((d) => d.dispose());
}

export function getCached3mf(key: string): ArrayBuffer | null {
  if (cached3mfEntry && cached3mfEntry.key === key) {
    return cached3mfEntry.buffer;
  }
  return null;
}

export function getCached3mfEntry(key: string): Cached3mfEntry | null {
  if (cached3mfEntry && cached3mfEntry.key === key) {
    return cached3mfEntry;
  }
  return null;
}

export function setCached3mf(
  key: string,
  buffer: ArrayBuffer,
  group?: THREE.Group,
  disposables?: Array<{ dispose: () => void }>
): void {
  if (cached3mfEntry && cached3mfEntry.key !== key) {
    disposeCachedEntry(cached3mfEntry);
  } else if (cached3mfEntry && cached3mfEntry.group && cached3mfEntry.group !== group) {
    disposeCachedEntry(cached3mfEntry);
  }
  cached3mfEntry = { key, buffer, group, disposables };
}

export function rebindClippingPlane(root: THREE.Object3D, clippingPlane: THREE.Plane): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        if ("clippingPlanes" in m) {
          (m as THREE.MeshStandardMaterial).clippingPlanes = [clippingPlane];
        }
      });
    } else if (mat && "clippingPlanes" in mat) {
      (mat as THREE.MeshStandardMaterial).clippingPlanes = [clippingPlane];
    }
  });
}

export function clearCached3mf(): void {
  disposeCachedEntry(cached3mfEntry);
  cached3mfEntry = null;
}

/**
 * Generate planar UVs on Z-up 3MF geometries for horizontal FDM layer-line bump mapping:
 * - Vertical walls (|nz| < 0.5): U = horizontal perimeter coord, V = z / wallHeightMm
 * - Flat top/bottom faces (|nz| >= 0.5): (0, 0) so artwork stays razor smooth
 */
export function computeSideWallUvs(
  geometry: THREE.BufferGeometry,
  wallHeightMm: number
): void {
  const pos = geometry.getAttribute("position");
  if (!pos) return;
  if (!geometry.getAttribute("normal")) {
    geometry.computeVertexNormals();
  }
  const norm = geometry.getAttribute("normal");
  const uvs = new Float32Array(pos.count * 2);
  const h = Math.max(0.04, wallHeightMm || 1);

  for (let i = 0; i < pos.count; i++) {
    const nz = Math.abs(norm.getZ(i));
    if (nz < 0.5) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      uvs[i * 2] = (x + y) * 0.05;
      uvs[i * 2 + 1] = z / h;
    } else {
      uvs[i * 2] = 0;
      uvs[i * 2 + 1] = 0;
    }
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
}

/**
 * Offset the horizontal Z-slice clipping plane slightly above the exact layer height
 * so it never lies coplanar with a mesh's top triangles (which causes GPU Z-fighting speckles).
 */
export function computeClipConstant(sliceMm: number, maxTotalMm: number): number {
  if (sliceMm >= maxTotalMm - 1e-4) {
    return maxTotalMm + 1.0;
  }
  return sliceMm + 0.002;
}

/**
 * Rotate Z-up 3MF geometry into Three.js Y-up space, center X/Z at 0,
 * and shift Y so the bottom of the model rests flush on the Y=0 build plate.
 */
export function centerAndOrient3mfGroup(root: THREE.Object3D): {
  size: THREE.Vector3;
  minY: number;
} {
  root.position.set(0, 0, 0);
  root.rotation.set(-Math.PI / 2, 0, 0);
  root.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  if (box.isEmpty()) {
    return { size, minY: 0 };
  }

  box.getSize(size);
  box.getCenter(center);

  root.position.set(-center.x, -box.min.y, -center.z);
  root.updateMatrixWorld(true);

  return { size, minY: 0 };
}

/**
 * Create a repeating grayscale CanvasTexture representing horizontal FDM layer lines.
 * Scaled vertically so ridges repeat roughly once per layerHeightMm across wallHeightMm.
 */
export function createLayerLineBumpTexture(
  layerHeightMm: number,
  wallHeightMm = 1
): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const img = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    const t = y / canvas.height;
    // Rounded bead profile: bright ridge in middle of layer, darker crease at boundary
    const val = Math.round(128 + 115 * Math.sin(t * Math.PI));
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      img.data[i] = val;
      img.data[i + 1] = val;
      img.data[i + 2] = val;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  const lh = Math.max(0.04, layerHeightMm || 0.08);
  const repeatsY = Math.max(1, wallHeightMm / lh);
  tex.repeat.set(1, repeatsY);
  tex.needsUpdate = true;
  return tex;
}

function extractColorFromMaterial(mat: THREE.Material | undefined): THREE.Color {
  if (mat && "color" in mat && mat.color instanceof THREE.Color) {
    return mat.color.clone();
  }
  return new THREE.Color(0xcbd5e1);
}

/**
 * Replace ThreeMFLoader materials with realistic matte-satin PLA MeshStandardMaterials
 * that preserve each part's displaycolor and honor the active Z-slice clipping plane.
 */
export function applyPlaMaterialsTo3mfGroup(
  root: THREE.Object3D,
  options: PlaMaterialOptions
): Array<{ dispose: () => void }> {
  const created: Array<{ dispose: () => void }> = [];
  const toDispose = new Set<THREE.Material>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    // ThreeMFLoader builds non-indexed geometries with only `position` (no `normal` or `uv`),
    // which renders solid black under MeshStandardMaterial until normals are computed.
    if (obj.geometry instanceof THREE.BufferGeometry && !obj.geometry.getAttribute("normal")) {
      obj.geometry.computeVertexNormals();
    }
    if (
      options.bumpMap &&
      obj.geometry instanceof THREE.BufferGeometry &&
      !obj.geometry.getAttribute("uv")
    ) {
      computeSideWallUvs(obj.geometry, options.wallHeightMm ?? 1);
    }
    const hasUvs =
      obj.geometry instanceof THREE.BufferGeometry && Boolean(obj.geometry.getAttribute("uv"));
    const orig = obj.material;
    const makeMat = (m: THREE.Material | undefined) => {
      const mat = new THREE.MeshStandardMaterial({
        color: extractColorFromMaterial(m),
        roughness: 0.52,
        metalness: 0.04,
        side: THREE.FrontSide,
        clippingPlanes: [options.clippingPlane],
      });
      if (options.bumpMap && hasUvs) {
        mat.bumpMap = options.bumpMap;
        mat.bumpScale = 0.018;
      }
      return mat;
    };

    if (Array.isArray(orig)) {
      const next = orig.map((m) => {
        toDispose.add(m);
        const nm = makeMat(m);
        created.push(nm);
        return nm;
      });
      obj.material = next;
    } else {
      if (orig) toDispose.add(orig);
      const nm = makeMat(orig);
      created.push(nm);
      obj.material = nm;
    }
  });

  toDispose.forEach((m) => m.dispose());
  return created;
}

/**
 * Recursively dispose geometries and materials inside an Object3D subtree.
 * Does not dispose externally owned shared textures.
 */
export function disposeObject3D(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();

  root.traverse((obj) => {
    const anyObj = obj as THREE.Mesh & THREE.Line;
    if (anyObj.geometry instanceof THREE.BufferGeometry) {
      geos.add(anyObj.geometry);
    }
    const mat = anyObj.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        if (m) mats.add(m);
      });
    } else if (mat) {
      mats.add(mat);
    }
  });

  geos.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
}
