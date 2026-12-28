import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  applyPlaMaterialsTo3mfGroup,
  centerAndOrient3mfGroup,
  clearCached3mf,
  computeClipConstant,
  disposeObject3D,
  getCached3mf,
  getCached3mfEntry,
  rebindClippingPlane,
  setCached3mf,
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

  it("converts mesh materials to front-sided PLA MeshStandardMaterial preserving color and clippingPlane", () => {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10),
      new THREE.MeshBasicMaterial({ color: "#0086D6" })
    );
    group.add(mesh);
    const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.5);

    const disposables = applyPlaMaterialsTo3mfGroup(group, { clippingPlane: plane });
    const mat = mesh.material as unknown as THREE.MeshStandardMaterial;

    expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mat.color.getHexString().toLowerCase()).toBe("0086d6");
    expect(mat.side).toBe(THREE.FrontSide);
    expect(mat.clippingPlanes).toContain(plane);
    expect(mat.roughness).toBeGreaterThanOrEqual(0.45);
    expect(mat.roughness).toBeLessThanOrEqual(0.65);
    expect(disposables.length).toBeGreaterThan(0);
  });

  it("offsets clipping plane constant above exact layer tops to prevent top-surface Z-fighting", () => {
    expect(computeClipConstant(1.04, 1.04)).toBeGreaterThan(1.04);
    expect(computeClipConstant(0.4, 1.04)).toBeGreaterThan(0.4);
    expect(computeClipConstant(0.4, 1.04)).toBeLessThan(0.41);
  });

  it("computes normals on position-only ThreeMFLoader geometries so they are not black", () => {
    const group = new THREE.Group();
    // Mirror ThreeMFLoader output: non-indexed BufferGeometry with ONLY 'position'
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(
        [0, 0, 0, 10, 0, 0, 10, 10, 0],
        3
      )
    );
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: "#EC008C" }));
    group.add(mesh);
    const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 5);

    applyPlaMaterialsTo3mfGroup(group, { clippingPlane: plane });
    const normals = geo.getAttribute("normal");
    expect(normals).toBeDefined();
    expect(normals.count).toBe(3);
    // Outward normal of CCW triangle in XY plane is (0, 0, 1)
    expect(normals.getZ(0)).toBeCloseTo(1, 4);
  });

  it("generates planar side-wall UVs when bumpMap is passed so vertical walls show layer lines", () => {
    const group = new THREE.Group();
    // Vertical wall triangle (normal along +Y in Z-up 3MF space) + flat top triangle (normal +Z)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(
        [
          0, 0, 0, 10, 0, 0, 10, 0, 2, // vertical wall
          0, 0, 2, 10, 0, 2, 10, 10, 2, // flat top
        ],
        3
      )
    );
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: "#F4EE2A" }));
    group.add(mesh);
    const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 5);
    const fakeBump = new THREE.Texture();

    applyPlaMaterialsTo3mfGroup(group, {
      clippingPlane: plane,
      bumpMap: fakeBump,
      layerHeightMm: 0.08,
      wallHeightMm: 2,
    });
    const mat = mesh.material as unknown as THREE.MeshStandardMaterial;
    const uvs = geo.getAttribute("uv");
    expect(uvs).toBeDefined();
    expect(mat.bumpMap).toBe(fakeBump);
    // Vertical wall vertex at z=2 gets V=1.0; flat top vertex stays at (0, 0)
    expect(uvs.getY(2)).toBeCloseTo(1.0, 4);
    expect(uvs.getX(3)).toBeCloseTo(0, 4);
    expect(uvs.getY(3)).toBeCloseTo(0, 4);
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

  it("caches the last exact 3MF buffer and parsed group, rebinding clipping planes cleanly", () => {
    clearCached3mf();
    const buf = new ArrayBuffer(16);
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));

    expect(getCached3mf("proj-1:a")).toBeNull();
    setCached3mf("proj-1:a", buf, group);
    expect(getCached3mf("proj-1:a")).toBe(buf);
    expect(getCached3mfEntry("proj-1:a")?.group).toBe(group);
    expect(getCached3mf("proj-1:b")).toBeNull();

    const newPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.5);
    rebindClippingPlane(group, newPlane);
    expect(mat.clippingPlanes).toEqual([newPlane]);

    const matSpy = vi.spyOn(mat, "dispose");
    clearCached3mf();
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(getCached3mf("proj-1:a")).toBeNull();
  });
});
