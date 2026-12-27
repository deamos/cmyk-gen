import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Upload } from "lucide-react";
import type { Preview3DGrid } from "../types/cmyk";
import { applyCornerDragDelta, type ResizeHandle } from "../utils/sizing";

interface PreviewCanvas3DProps {
  preview3d: Preview3DGrid | null;
  previewDataUrl: string | null;
  widthMm: number;
  heightMm: number;
  totalThicknessMm: number;
  baseThicknessMm: number;
  layerHeightMm: number;
  baseColorHex: string;
  lockAspect: boolean;
  borderEnabled: boolean;
  borderThicknessMm: number;
  borderHeightMm: number;
  borderColorHex: string;
  borderRadiusMm: number;
  buildVolumeX: number;
  buildVolumeY: number;
  buildVolumeZ: number;
  onResize: (widthMm: number, heightMm: number) => void;
  onUploadFile: (file: File) => void;
}

function makeRoundedRectShape(w: number, h: number, radius: number): THREE.Shape {
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.max(0, Math.min(radius, hw * 0.99, hh * 0.99));
  const shape = new THREE.Shape();
  if (r <= 0.01) {
    shape.moveTo(-hw, -hh);
    shape.lineTo(hw, -hh);
    shape.lineTo(hw, hh);
    shape.lineTo(-hw, hh);
    shape.closePath();
    return shape;
  }
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return shape;
}

function makeRoundedRectHole(w: number, h: number, radius: number): THREE.Path {
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.max(0, Math.min(radius, hw * 0.99, hh * 0.99));
  const path = new THREE.Path();
  if (r <= 0.01) {
    path.moveTo(-hw, -hh);
    path.lineTo(-hw, hh);
    path.lineTo(hw, hh);
    path.lineTo(hw, -hh);
    path.closePath();
    return path;
  }
  path.moveTo(-hw + r, -hh);
  path.quadraticCurveTo(-hw, -hh, -hw, -hh + r);
  path.lineTo(-hw, hh - r);
  path.quadraticCurveTo(-hw, hh, -hw + r, hh);
  path.lineTo(hw - r, hh);
  path.quadraticCurveTo(hw, hh, hw, hh - r);
  path.lineTo(hw, -hh + r);
  path.quadraticCurveTo(hw, -hh, hw - r, -hh);
  path.closePath();
  return path;
}

const CORNER_DEFS: Array<{ id: ResizeHandle; sx: number; sz: number }> = [
  { id: "nw", sx: -1, sz: -1 },
  { id: "ne", sx: 1, sz: -1 },
  { id: "sw", sx: -1, sz: 1 },
  { id: "se", sx: 1, sz: 1 },
];

export const PreviewCanvas3D: React.FC<PreviewCanvas3DProps> = ({
  preview3d,
  previewDataUrl,
  widthMm,
  heightMm,
  totalThicknessMm,
  baseThicknessMm,
  layerHeightMm,
  baseColorHex,
  lockAspect,
  borderEnabled,
  borderThicknessMm,
  borderHeightMm,
  borderColorHex,
  borderRadiusMm,
  buildVolumeX,
  buildVolumeY,
  buildVolumeZ,
  onResize,
  onUploadFile,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [zSliceLayer, setZSliceLayer] = useState<number>(30);
  const [webglError, setWebglError] = useState<string>("");
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const lh = Math.max(0.04, layerHeightMm || 0.08);
  const baseLayers = Math.max(0, Math.round(baseThicknessMm / lh));
  const colorStackLayers = Math.max(1, Math.round(Math.max(lh, totalThicknessMm) / lh) - baseLayers);
  const borderLayers =
    borderEnabled && borderThicknessMm > 0
      ? Math.max(colorStackLayers, Math.round(borderHeightMm / lh))
      : colorStackLayers;
  const maxTotalLayers = baseLayers + borderLayers;

  useEffect(() => {
    setZSliceLayer(maxTotalLayers);
  }, [maxTotalLayers]);

  // Keep latest callbacks/props in refs so persistent pointer handlers never go stale
  const resizeRef = useRef({ widthMm, heightMm, lockAspect, onResize });
  resizeRef.current = { widthMm, heightMm, lockAspect, onResize };

  // Persistent Three.js scene objects (created once, updated instantaneously on prop changes!)
    const sceneCtxRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    modelGroup: THREE.Group;
    bedGroup: THREE.Group;
    handleMeshes: THREE.Mesh[];
    loader: THREE.TextureLoader;
    disposables: Array<{ dispose: () => void }>;
    bedDisposables: Array<{ dispose: () => void }>;
    textures: THREE.Texture[];
  } | null>(null);

  const cachedTopTexRef = useRef<{ url: string; tex: THREE.Texture } | null>(null);

  // Initialize persistent WebGL renderer once on mount
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setWebglError("WebGL is unavailable in this browser environment.");
      return;
    }

    setWebglError("");
    const getSize = () => ({
      w: Math.max(320, container.clientWidth),
      h: Math.max(500, container.clientHeight || 560),
    });
    const init = getSize();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(init.w, init.h);
    renderer.setClearColor(0x0b1120, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, init.w / init.h, 0.5, 2000);
    camera.position.set(0, 110, 135);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.95));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.65);
    keyLight.position.set(140, 220, 140);
    scene.add(keyLight);

    const bedGroup = new THREE.Group();
    scene.add(bedGroup);

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);

    // 4 interactive draggable corner pegs for resizing X/Y directly in 3D
    const handleGeo = new THREE.CylinderGeometry(3.2, 3.2, 2.2, 20);
    const handleMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
    const handleMeshes = CORNER_DEFS.map((def) => {
      const m = new THREE.Mesh(handleGeo, handleMat);
      m.userData.handle = def.id;
      scene.add(m);
      return m;
    });

    const ctxObj = {
      renderer,
      scene,
      camera,
      controls,
      modelGroup,
      bedGroup,
      handleMeshes,
      loader: new THREE.TextureLoader(),
      disposables: [] as Array<{ dispose: () => void }>,
      bedDisposables: [] as Array<{ dispose: () => void }>,
      textures: [] as THREE.Texture[],
    };
    sceneCtxRef.current = ctxObj;

    // Raycasted 3D corner dragging on the Y=0 build plate plane
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hitPoint = new THREE.Vector3();
    let dragState: {
      handle: ResizeHandle;
      startX: number;
      startZ: number;
      startW: number;
      startH: number;
    } | null = null;

    const getNDC = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      return new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
    };

    const onPointerDown = (e: PointerEvent) => {
      raycaster.setFromCamera(getNDC(e), camera);
      const hits = raycaster.intersectObjects(handleMeshes, false);
      if (hits.length > 0 && raycaster.ray.intersectPlane(plane, hitPoint)) {
        const handle = hits[0].object.userData.handle as ResizeHandle;
        dragState = {
          handle,
          startX: hitPoint.x,
          startZ: hitPoint.z,
          startW: resizeRef.current.widthMm,
          startH: resizeRef.current.heightMm,
        };
        controls.enabled = false;
        renderer.domElement.style.cursor = "grabbing";
        renderer.domElement.setPointerCapture(e.pointerId);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      raycaster.setFromCamera(getNDC(e), camera);
      if (!dragState) {
        const hits = raycaster.intersectObjects(handleMeshes, false);
        renderer.domElement.style.cursor = hits.length > 0 ? "nwse-resize" : "grab";
        return;
      }
      if (raycaster.ray.intersectPlane(plane, hitPoint)) {
        const dxMm = (hitPoint.x - dragState.startX) * 2;
        const dyMm = (hitPoint.z - dragState.startZ) * 2;
        const next = applyCornerDragDelta(
          dragState.handle,
          dragState.startW,
          dragState.startH,
          dxMm,
          dyMm,
          resizeRef.current.lockAspect
        );
        resizeRef.current.onResize(next.widthMm, next.heightMm);
      }
    };

    const onPointerUp = () => {
      if (dragState) {
        dragState = null;
        controls.enabled = true;
        renderer.domElement.style.cursor = "grab";
      }
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointercancel", onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      const { w, h } = getSize();
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      resizeObserver.disconnect();
      cancelAnimationFrame(rafId);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointercancel", onPointerUp);
      controls.dispose();
      handleGeo.dispose();
      handleMat.dispose();
      cachedTopTexRef.current?.tex.dispose();
      cachedTopTexRef.current = null;
      ctxObj.textures.forEach((t) => t.dispose());
      ctxObj.disposables.forEach((d) => d.dispose());
      ctxObj.bedDisposables.forEach((d) => d.dispose());
      renderer.dispose();
      sceneCtxRef.current = null;
    };
  }, []);

  // Update workspace build plate rectangle whenever build volume settings change
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const { bedGroup } = ctx;
    while (bedGroup.children.length > 0) bedGroup.remove(bedGroup.children[0]);
    ctx.bedDisposables.forEach((d) => d.dispose());
    ctx.bedDisposables = [];

    const maxBed = Math.max(buildVolumeX, buildVolumeY, 100);
    const grid = new THREE.GridHelper(maxBed, Math.round(maxBed / 20), 0x334155, 0x1e293b);
    grid.position.y = -0.05;
    grid.scale.set(buildVolumeX / maxBed, 1, buildVolumeY / maxBed);
    bedGroup.add(grid);

    const hbx = buildVolumeX / 2;
    const hby = buildVolumeY / 2;
    const bedPts = [
      new THREE.Vector3(-hbx, 0, -hby),
      new THREE.Vector3(hbx, 0, -hby),
      new THREE.Vector3(hbx, 0, hby),
      new THREE.Vector3(-hbx, 0, hby),
    ];
    const borderGeo = new THREE.BufferGeometry().setFromPoints(bedPts);
    const borderMat = new THREE.LineBasicMaterial({ color: 0x475569 });
    bedGroup.add(new THREE.LineLoop(borderGeo, borderMat));
    ctx.bedDisposables.push(grid.geometry as THREE.BufferGeometry, borderGeo, borderMat);
  }, [buildVolumeX, buildVolumeY, buildVolumeZ]);

  // Update model geometry & materials instantaneously on any prop change (no renderer teardown!)
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;

    const { modelGroup, handleMeshes, renderer, loader } = ctx;
    while (modelGroup.children.length > 0) {
      modelGroup.remove(modelGroup.children[0]);
    }
    ctx.disposables.forEach((d) => d.dispose());
    ctx.disposables = [];
    ctx.textures.forEach((t) => t.dispose());
    ctx.textures = [];

    const effectiveRadius = borderEnabled ? Math.max(0, borderRadiusMm) : 0;
    const effectiveBorderThick = borderEnabled ? Math.max(0, borderThicknessMm) : 0;
    // Outer footprint expands outward around the image so adding a border NEVER shrinks the image!
    const outerW = widthMm + 2 * effectiveBorderThick;
    const outerH = heightMm + 2 * effectiveBorderThick;

    // Position the 4 interactive corner resize handles around the outer model footprint
    const hw = outerW / 2;
    const hh = outerH / 2;
    CORNER_DEFS.forEach((def, idx) => {
      handleMeshes[idx].position.set(def.sx * (hw + 2.5), 1.1, def.sz * (hh + 2.5));
      handleMeshes[idx].visible = Boolean(previewDataUrl || preview3d);
    });

    const sliceMm = Math.min(maxTotalLayers * lh, zSliceLayer * lh);
    const snappedBaseMm = baseLayers * lh;
    const visibleBaseMm = Math.min(snappedBaseMm, sliceMm);
    const visibleColorMm = Math.max(0, Math.min(colorStackLayers * lh, sliceMm - visibleBaseMm));
    // Border starts flush on the build plate (y = 0) and is completely INDEPENDENT of base thickness!
    const visibleBorderH = borderEnabled && effectiveBorderThick > 0.05
      ? Math.max(0, Math.min(borderHeightMm, sliceMm))
      : 0;

    // 1. Base Slab strictly under the image footprint (widthMm x heightMm, y = 0 .. visibleBaseMm)
    if (visibleBaseMm > 0.005) {
      const baseShape = makeRoundedRectShape(widthMm, heightMm, 0);
      const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
        depth: visibleBaseMm,
        bevelEnabled: false,
        curveSegments: 1,
      });
      baseGeo.rotateX(-Math.PI / 2);
      const baseMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(baseColorHex),
        roughness: 0.72,
        metalness: 0.05,
      });
      modelGroup.add(new THREE.Mesh(baseGeo, baseMat));

      const baseEdges = new THREE.EdgesGeometry(baseGeo, 25);
      const baseEdgeMat = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.65 });
      modelGroup.add(new THREE.LineSegments(baseEdges, baseEdgeMat));
      ctx.disposables.push(baseGeo, baseMat, baseEdges, baseEdgeMat);
    }

    // 2. CMYK Color Stack — ALWAYS keeps exact image size (widthMm x heightMm)!
    if (visibleColorMm > 0.005) {
      const colorGeo = new THREE.BoxGeometry(widthMm, visibleColorMm, heightMm);
      const makeSideMat = (dataUrl: string | undefined) => {
        if (!dataUrl || effectiveBorderThick > 0.05) {
          return new THREE.MeshStandardMaterial({
            color: new THREE.Color(effectiveBorderThick > 0.05 ? borderColorHex : "#cbd5e1"),
            roughness: 0.65,
          });
        }
        const tex = loader.load(dataUrl);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        ctx.textures.push(tex);
        return new THREE.MeshBasicMaterial({ map: tex });
      };

      const st = preview3d?.side_textures;
      const matEast = makeSideMat(st?.east);
      const matWest = makeSideMat(st?.west);
      const matSouth = makeSideMat(st?.south);
      const matNorth = makeSideMat(st?.north);

      // Reuse cached top texture when URL hasn't changed for instant zero-flicker drags!
      let topTex: THREE.Texture | null = null;
      if (previewDataUrl) {
        if (cachedTopTexRef.current && cachedTopTexRef.current.url === previewDataUrl) {
          topTex = cachedTopTexRef.current.tex;
        } else {
          cachedTopTexRef.current?.tex.dispose();
          topTex = loader.load(previewDataUrl);
          topTex.colorSpace = THREE.SRGBColorSpace;
          topTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
          topTex.minFilter = THREE.LinearMipmapLinearFilter;
          topTex.magFilter = THREE.LinearFilter;
          cachedTopTexRef.current = { url: previewDataUrl, tex: topTex };
        }
      }

      const topMat = topTex
        ? new THREE.MeshBasicMaterial({ map: topTex })
        : new THREE.MeshStandardMaterial({ color: 0x334155 });
      const bottomMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(baseColorHex),
        roughness: 0.7,
      });

      const colorMesh = new THREE.Mesh(colorGeo, [
        matEast,
        matWest,
        topMat,
        bottomMat,
        matSouth,
        matNorth,
      ]);
      colorMesh.position.y = visibleBaseMm + visibleColorMm / 2;
      modelGroup.add(colorMesh);
      ctx.disposables.push(colorGeo, matEast, matWest, matSouth, matNorth, topMat, bottomMat);
    }

    // 3. Outer Smooth Vector Border Frame (y = 0 .. borderHeightMm, independent of base thickness!)
    if (borderEnabled && effectiveBorderThick > 0.05 && visibleBorderH > 0.005) {
      const outerShape = makeRoundedRectShape(outerW, outerH, effectiveRadius);
      outerShape.holes.push(makeRoundedRectHole(widthMm, heightMm, 0));

      const borderGeo = new THREE.ExtrudeGeometry(outerShape, {
        depth: visibleBorderH,
        bevelEnabled: false,
        curveSegments: 24,
      });
      borderGeo.rotateX(-Math.PI / 2);
      const borderMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(borderColorHex),
        roughness: 0.55,
        metalness: 0.05,
      });
      const borderMesh = new THREE.Mesh(borderGeo, borderMat);
      borderMesh.position.y = 0; // Always sits directly on the build plate!
      modelGroup.add(borderMesh);

      ctx.disposables.push(borderGeo, borderMat);
    }

    // Subtle emerald seam line between Base and Color Stack (around image footprint)
    if (visibleBaseMm > 0.005 && visibleColorMm > 0.005) {
      const seamShape = makeRoundedRectShape(widthMm + 0.14, heightMm + 0.14, 0);
      const pts = seamShape.getPoints(4).map((p) => new THREE.Vector3(p.x, visibleBaseMm, -p.y));
      const seamGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const seamMat = new THREE.LineBasicMaterial({ color: 0x34d399 });
      modelGroup.add(new THREE.LineLoop(seamGeo, seamMat));
      ctx.disposables.push(seamGeo, seamMat);
    }
  }, [
    preview3d,
    previewDataUrl,
    widthMm,
    heightMm,
    baseLayers,
    colorStackLayers,
    maxTotalLayers,
    lh,
    baseColorHex,
    borderEnabled,
    borderThicknessMm,
    borderHeightMm,
    borderColorHex,
    borderRadiusMm,
    zSliceLayer,
  ]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  return (
    <div className="h-full flex flex-col gap-3">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-100">3D Model &amp; Layer Stack</span>
          <span className="font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-[11px]">
            Layer {Math.min(zSliceLayer, maxTotalLayers)} / {maxTotalLayers} (
            {(Math.min(zSliceLayer, maxTotalLayers) * lh).toFixed(2)} mm)
          </span>
        </div>
        <label className="flex items-center gap-2 text-slate-400">
          <span>Z-Slice</span>
          <input
            type="range"
            min="1"
            max={maxTotalLayers}
            value={Math.min(zSliceLayer, maxTotalLayers)}
            onChange={(e) => setZSliceLayer(Number(e.target.value))}
            className="w-36"
          />
        </label>
      </div>

      {webglError ? (
        <div className="min-h-[520px] rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-center text-xs text-amber-300">
          {webglError}
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFile(true);
          }}
          onDragLeave={() => setIsDraggingFile(false)}
          onDrop={onDrop}
          className={`flex-1 min-h-0 relative rounded-lg border overflow-hidden bg-slate-950 transition ${
            isDraggingFile ? "border-emerald-400" : "border-slate-800"
          }`}
        >
          <div ref={containerRef} className="w-full h-full min-h-[420px]" />

          {!preview3d && !previewDataUrl && (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/75 cursor-pointer text-center p-8"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.heic,.avif,.webp,.bmp,.tiff,.gif,.png,.jpg,.jpeg"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadFile(file);
                  e.target.value = "";
                }}
              />
              <Upload className="w-10 h-10 text-emerald-400 mb-3" />
              <p className="text-sm font-semibold text-slate-100">Drop any image here or click to browse</p>
              <p className="text-xs text-slate-400 mt-1">Supports JPG, PNG, WEBP, GIF, BMP, TIFF, AVIF, HEIC</p>
            </div>
          )}

          <div className="absolute bottom-3 left-3 bg-slate-900/90 border border-slate-700 rounded-lg px-3 py-2 text-[11px] font-mono text-slate-300 space-y-0.5 pointer-events-none">
            <div>
              Size: {widthMm.toFixed(1)} × {heightMm.toFixed(1)} mm · Base: {baseLayers}L ({(baseLayers * lh).toFixed(2)} mm)
            </div>
            <div>
              CMYK Stack: {colorStackLayers}L ({(colorStackLayers * lh).toFixed(2)} mm)
              {borderEnabled && borderThicknessMm > 0 ? ` · Border: ${borderHeightMm.toFixed(1)} mm` : ""}
            </div>
            <div>Drag green corner pegs to resize · Drag scene to orbit · Scroll to zoom</div>
          </div>
        </div>
      )}
    </div>
  );
};
