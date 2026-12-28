import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";
import { Upload } from "lucide-react";
import { fetch3mfBytes } from "../api/client";
import type { Preview3DGrid, PrintParameters } from "../types/cmyk";
import { DebouncedPreviewController } from "../utils/previewSync";
import { applyCornerDragDelta, type ResizeHandle } from "../utils/sizing";
import {
  applyPlaMaterialsTo3mfGroup,
  centerAndOrient3mfGroup,
  clearCached3mf,
  computeClipConstant,
  createLayerLineBumpTexture,
  getCached3mfEntry,
  rebindClippingPlane,
  setCached3mf,
} from "../utils/threemfScene";

type RenderMode = "auto" | "preview" | "exact";
type ExactStatus = "idle" | "loading" | "ready" | "error";

interface PreviewCanvas3DProps {
  projectId: string | null;
  params: PrintParameters | null;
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
  projectId,
  params,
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
  const [renderMode, setRenderMode] = useState<RenderMode>("auto");
  const [exactStatus, setExactStatus] = useState<ExactStatus>("idle");
  const [exactLoadedKey, setExactLoadedKey] = useState<string>("");
  const [exactProgress, setExactProgress] = useState<{ pct: number; stage: string }>({
    pct: 0,
    stage: "",
  });

  const lh = Math.max(0.04, layerHeightMm || 0.08);
  const baseLayers = Math.max(0, Math.round(baseThicknessMm / lh));
  const colorStackLayers = Math.max(1, Math.round(Math.max(lh, totalThicknessMm) / lh) - baseLayers);
  const borderLayers =
    borderEnabled && borderThicknessMm > 0
      ? Math.max(colorStackLayers, Math.round(borderHeightMm / lh))
      : colorStackLayers;
  const maxTotalLayers = baseLayers + borderLayers;
  const sliceMm = Math.min(maxTotalLayers * lh, zSliceLayer * lh);

  useEffect(() => {
    setZSliceLayer(maxTotalLayers);
  }, [maxTotalLayers]);

  const paramsKey = useMemo(() => {
    if (!projectId || !params) return "";
    return `${projectId}:${JSON.stringify(params)}`;
  }, [projectId, params]);

  const latestKeyRef = useRef<string>(paramsKey);
  latestKeyRef.current = paramsKey;

  const exactLoadedKeyRef = useRef<string>("");
  const lhRef = useRef<number>(lh);
  lhRef.current = lh;

  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(0, -1, 0), maxTotalLayers * lh));

  // Keep latest callbacks/props in refs so persistent pointer handlers never go stale
  const resizeRef = useRef({ widthMm, heightMm, lockAspect, onResize });
  resizeRef.current = { widthMm, heightMm, lockAspect, onResize };

  // Persistent Three.js scene objects (created once, updated instantaneously on prop changes!)
  const sceneCtxRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    previewGroup: THREE.Group;
    exactMeshGroup: THREE.Group;
    bedGroup: THREE.Group;
    handleMeshes: THREE.Mesh[];
    loader: THREE.TextureLoader;
    disposables: Array<{ dispose: () => void }>;
    bedDisposables: Array<{ dispose: () => void }>;
    exactDisposables: Array<{ dispose: () => void }>;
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
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.localClippingEnabled = true;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, init.w / init.h, 0.5, 2000);
    camera.position.set(0, 110, 135);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0);

    // Balanced PBR lighting (Three.js r155+ divides diffuse by PI, so these sum to ~0.98 on top faces
    // to match the 2D 3MF simulation brightness accurately from any viewing angle!)
    scene.add(new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.85));
    const keyLight = new THREE.DirectionalLight(0xfffdf5, 1.65);
    keyLight.position.set(140, 220, 140);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0xe0f2fe, 0.7);
    rimLight.position.set(-120, 90, -140);
    scene.add(rimLight);
    const bottomFill = new THREE.DirectionalLight(0xffffff, 1.1);
    bottomFill.position.set(0, -180, 60);
    scene.add(bottomFill);

    const bedGroup = new THREE.Group();
    scene.add(bedGroup);

    const previewGroup = new THREE.Group();
    scene.add(previewGroup);

    const exactMeshGroup = new THREE.Group();
    exactMeshGroup.visible = false;
    scene.add(exactMeshGroup);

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
      previewGroup,
      exactMeshGroup,
      bedGroup,
      handleMeshes,
      loader: new THREE.TextureLoader(),
      disposables: [] as Array<{ dispose: () => void }>,
      bedDisposables: [] as Array<{ dispose: () => void }>,
      exactDisposables: [] as Array<{ dispose: () => void }>,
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
      // Detach cached exact 3MF meshes WITHOUT disposing so 2D <-> 3D tab switches are instant!
      while (ctxObj.exactMeshGroup.children.length > 0) {
        ctxObj.exactMeshGroup.remove(ctxObj.exactMeshGroup.children[0]);
      }
      ctxObj.exactDisposables = [];
      ctxObj.textures.forEach((t) => t.dispose());
      ctxObj.disposables.forEach((d) => d.dispose());
      ctxObj.bedDisposables.forEach((d) => d.dispose());
      renderer.dispose();
      exactLoadedKeyRef.current = "";
      sceneCtxRef.current = null;
    };
  }, []);

  // Keep Z-slice clipping plane synced immediately (with clearance above exact layer tops!)
  useEffect(() => {
    clipPlaneRef.current.constant = computeClipConstant(sliceMm, maxTotalLayers * lh);
  }, [sliceMm, maxTotalLayers, lh]);

  // Debounced exact 3MF fetch & parse
  const exactControllerRef = useRef<DebouncedPreviewController<
    { projectId: string; params: PrintParameters; key: string },
    { key: string; buffer: ArrayBuffer }
  > | null>(null);

  const attachExactGroup = (
    key: string,
    group: THREE.Group,
    disposables: Array<{ dispose: () => void }>
  ) => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    while (ctx.exactMeshGroup.children.length > 0) {
      ctx.exactMeshGroup.remove(ctx.exactMeshGroup.children[0]);
    }
    ctx.exactDisposables = disposables;
    rebindClippingPlane(group, clipPlaneRef.current);
    ctx.exactMeshGroup.add(group);
    exactLoadedKeyRef.current = key;
    setExactProgress({ pct: 100, stage: "Ready" });
    setExactLoadedKey(key);
    setExactStatus("ready");
  };

  const mountExact3mfBuffer = (key: string, buffer: ArrayBuffer): boolean => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return false;
    try {
      setExactProgress({ pct: 92, stage: "Parsing 3MF geometry…" });
      const parsed = new ThreeMFLoader().parse(buffer);
      let meshCount = 0;
      parsed.traverse((o) => {
        if (o instanceof THREE.Mesh) meshCount += 1;
      });
      if (meshCount === 0) {
        setExactStatus("error");
        return false;
      }

      setExactProgress({ pct: 97, stage: "Applying PLA materials…" });
      const { size } = centerAndOrient3mfGroup(parsed);
      const currentLh = lhRef.current;
      const groupDisposables: Array<{ dispose: () => void }> = [];
      const bumpMap = createLayerLineBumpTexture(currentLh, Math.max(currentLh, size.y));
      if (bumpMap) groupDisposables.push(bumpMap);
      const matDisposables = applyPlaMaterialsTo3mfGroup(parsed, {
        clippingPlane: clipPlaneRef.current,
        bumpMap,
        layerHeightMm: currentLh,
        wallHeightMm: Math.max(currentLh, size.y),
      });
      groupDisposables.push(...matDisposables);

      setCached3mf(key, buffer, parsed, groupDisposables);
      attachExactGroup(key, parsed, groupDisposables);
      return true;
    } catch {
      setExactStatus("error");
      return false;
    }
  };

  if (!exactControllerRef.current) {
    exactControllerRef.current = new DebouncedPreviewController(
      async ({ projectId: pid, params: p, key }, signal) => {
        const buffer = await fetch3mfBytes(pid, p, signal, (pct, stage) => {
          if (key === latestKeyRef.current) {
            setExactProgress({ pct, stage });
          }
        });
        return { key, buffer };
      },
      ({ key, buffer }) => {
        if (key !== latestKeyRef.current) return;
        setExactProgress({ pct: 90, stage: "Parsing 3MF geometry…" });
        // Yield a frame so the Live Preview + progress bar paint before synchronous XML parse
        requestAnimationFrame(() => {
          if (key !== latestKeyRef.current) return;
          mountExact3mfBuffer(key, buffer);
        });
      },
      () => {
        setExactStatus("error");
      },
      500
    );
  }

  useEffect(() => {
    if (!projectId || !params || !paramsKey || renderMode === "preview") {
      exactControllerRef.current?.cancel();
      if (!projectId || !params) {
        clearCached3mf();
        exactLoadedKeyRef.current = "";
        setExactStatus("idle");
        setExactLoadedKey("");
        setExactProgress({ pct: 0, stage: "" });
      }
      return;
    }
    // Already mounted in the current WebGL scene for these exact params — nothing to do!
    if (
      exactLoadedKeyRef.current === paramsKey &&
      (sceneCtxRef.current?.exactMeshGroup.children.length ?? 0) > 0
    ) {
      setExactStatus("ready");
      setExactLoadedKey(paramsKey);
      return;
    }
    // Fast-path: re-attach the already-parsed THREE.Group in <1ms (zero lag, zero re-parse!)
    const cached = getCached3mfEntry(paramsKey);
    if (cached?.group) {
      exactControllerRef.current?.cancel();
      attachExactGroup(paramsKey, cached.group, cached.disposables ?? []);
      return;
    }
    if (cached?.buffer) {
      exactControllerRef.current?.cancel();
      setExactStatus("loading");
      setExactProgress({ pct: 90, stage: "Restoring cached 3MF…" });
      const raf = requestAnimationFrame(() => {
        if (paramsKey === latestKeyRef.current) {
          mountExact3mfBuffer(paramsKey, cached.buffer);
        }
      });
      return () => cancelAnimationFrame(raf);
    }
    setExactStatus("loading");
    setExactProgress({ pct: 5, stage: "Preparing exact 3MF…" });
    exactControllerRef.current?.schedule({ projectId, params, key: paramsKey });
  }, [projectId, params, paramsKey, renderMode]);

  useEffect(() => () => exactControllerRef.current?.cancel(), []);

  // Control which group is visible (zero blank frame while exact 3MF builds!)
  const hasFreshExact = exactStatus === "ready" && exactLoadedKey === paramsKey && paramsKey !== "";
  const showingExact =
    renderMode === "exact" ? hasFreshExact : renderMode === "auto" && hasFreshExact;

  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    ctx.exactMeshGroup.visible = showingExact;
    ctx.previewGroup.visible = !showingExact;
  }, [showingExact]);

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

  // Update lit fast-preview geometry & materials instantaneously on any prop change
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;

    const { previewGroup, handleMeshes, renderer, loader } = ctx;
    while (previewGroup.children.length > 0) {
      previewGroup.remove(previewGroup.children[0]);
    }
    ctx.disposables.forEach((d) => d.dispose());
    ctx.disposables = [];
    ctx.textures.forEach((t) => t.dispose());
    ctx.textures = [];

    const effectiveRadius = borderEnabled ? Math.max(0, borderRadiusMm) : 0;
    const effectiveBorderThick = borderEnabled
      ? Math.max(0, Math.min(borderThicknessMm, widthMm * 0.45, heightMm * 0.45))
      : 0;

    // Position the 4 interactive corner resize handles around widthMm x heightMm
    // (aligned with the real 3MF footprint!)
    const hw = widthMm / 2;
    const hh = heightMm / 2;
    CORNER_DEFS.forEach((def, idx) => {
      handleMeshes[idx].position.set(def.sx * (hw + 2.5), 1.1, def.sz * (hh + 2.5));
      handleMeshes[idx].visible = Boolean(previewDataUrl || preview3d);
    });

    const snappedBaseMm = baseLayers * lh;
    const visibleBaseMm = Math.min(snappedBaseMm, sliceMm);
    // Color stack only appears once Z-slice rises above the solid base slab!
    const visibleColorMm =
      sliceMm > snappedBaseMm
        ? Math.max(0, Math.min(colorStackLayers * lh, sliceMm - snappedBaseMm))
        : 0;
    // Border aligned with threemf_exporter.py: inside widthMm x heightMm, starting at snappedBaseMm
    const innerW = Math.max(0.2, widthMm - 2 * effectiveBorderThick);
    const innerH = Math.max(0.2, heightMm - 2 * effectiveBorderThick);
    const maxBorderTopMm = maxTotalLayers * lh;
    const visibleBorderH =
      borderEnabled && effectiveBorderThick > 0.05 && sliceMm > snappedBaseMm
        ? Math.max(0, Math.min(maxBorderTopMm, sliceMm) - snappedBaseMm)
        : 0;

    const wallBump = createLayerLineBumpTexture(lh, Math.max(lh, maxBorderTopMm));
    if (wallBump) ctx.textures.push(wallBump);

    // 1. Base Slab (widthMm x heightMm, rounded outer corners when enabled, y = 0 .. visibleBaseMm)
    if (visibleBaseMm > 0.005) {
      const baseShape = makeRoundedRectShape(widthMm, heightMm, effectiveRadius);
      const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
        depth: visibleBaseMm,
        bevelEnabled: false,
        curveSegments: effectiveRadius > 0.01 ? 16 : 1,
      });
      baseGeo.rotateX(-Math.PI / 2);
      const baseMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(baseColorHex),
        roughness: 0.56,
        metalness: 0.04,
        bumpMap: wallBump ?? undefined,
        bumpScale: wallBump ? 0.016 : 0,
      });
      previewGroup.add(new THREE.Mesh(baseGeo, baseMat));

      const baseEdges = new THREE.EdgesGeometry(baseGeo, 25);
      const baseEdgeMat = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.5 });
      previewGroup.add(new THREE.LineSegments(baseEdges, baseEdgeMat));
      ctx.disposables.push(baseGeo, baseMat, baseEdges, baseEdgeMat);
    }

    // 2. CMYK Color Stack (lit PLA material, inner footprint when border is enabled)
    if (visibleColorMm > 0.005) {
      const stackW = effectiveBorderThick > 0.05 ? innerW : widthMm;
      const stackH = effectiveBorderThick > 0.05 ? innerH : heightMm;
      const colorGeo = new THREE.BoxGeometry(stackW, visibleColorMm, stackH);
      const makeSideMat = (dataUrl: string | undefined) => {
        if (!dataUrl || effectiveBorderThick > 0.05) {
          return new THREE.MeshStandardMaterial({
            color: new THREE.Color(effectiveBorderThick > 0.05 ? borderColorHex : "#cbd5e1"),
            roughness: 0.52,
            metalness: 0.04,
            bumpMap: wallBump ?? undefined,
            bumpScale: wallBump ? 0.018 : 0,
          });
        }
        const tex = loader.load(dataUrl);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        ctx.textures.push(tex);
        return new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.52,
          metalness: 0.04,
          bumpMap: wallBump ?? undefined,
          bumpScale: wallBump ? 0.018 : 0,
        });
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
          topTex.magFilter = THREE.NearestFilter;
          cachedTopTexRef.current = { url: previewDataUrl, tex: topTex };
        }
      }

      const topMat = topTex
        ? new THREE.MeshStandardMaterial({
          map: topTex,
          roughness: 0.48,
          metalness: 0.04,
        })
        : new THREE.MeshStandardMaterial({
          color: 0x334155,
          roughness: 0.55,
          metalness: 0.04,
        });
      const bottomMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(baseColorHex),
        roughness: 0.6,
        metalness: 0.04,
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
      previewGroup.add(colorMesh);
      ctx.disposables.push(colorGeo, matEast, matWest, matSouth, matNorth, topMat, bottomMat);
    }

    // 3. Solid Border Ring aligned with threemf_exporter.py (inside widthMm x heightMm, y = snappedBaseMm)
    if (borderEnabled && effectiveBorderThick > 0.05 && visibleBorderH > 0.005) {
      const innerRadius = Math.max(0, effectiveRadius - effectiveBorderThick);
      const outerShape = makeRoundedRectShape(widthMm, heightMm, effectiveRadius);
      outerShape.holes.push(makeRoundedRectHole(innerW, innerH, innerRadius));

      const borderGeo = new THREE.ExtrudeGeometry(outerShape, {
        depth: visibleBorderH,
        bevelEnabled: false,
        curveSegments: effectiveRadius > 0.01 ? 16 : 1,
      });
      borderGeo.rotateX(-Math.PI / 2);
      const borderMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(borderColorHex),
        roughness: 0.52,
        metalness: 0.04,
        bumpMap: wallBump ?? undefined,
        bumpScale: wallBump ? 0.018 : 0,
      });
      const borderMesh = new THREE.Mesh(borderGeo, borderMat);
      borderMesh.position.y = snappedBaseMm;
      previewGroup.add(borderMesh);

      ctx.disposables.push(borderGeo, borderMat);
    }

    // Subtle emerald seam line between Base and Color Stack
    if (visibleBaseMm > 0.005 && visibleColorMm > 0.005) {
      const seamShape = makeRoundedRectShape(widthMm + 0.14, heightMm + 0.14, effectiveRadius);
      const pts = seamShape.getPoints(effectiveRadius > 0.01 ? 16 : 4).map((p) => new THREE.Vector3(p.x, visibleBaseMm, -p.y));
      const seamGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const seamMat = new THREE.LineBasicMaterial({ color: 0x34d399 });
      previewGroup.add(new THREE.LineLoop(seamGeo, seamMat));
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
    sliceMm,
  ]);

  const setCameraPreset = (preset: "top" | "iso" | "bottom" | "edge") => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const { camera, controls } = ctx;
    const span = Math.max(widthMm, heightMm, 80);
    const totalH = maxTotalLayers * lh;
    controls.target.set(0, totalH * 0.5, 0);
    if (preset === "top") {
      camera.position.set(0, span * 1.45, 0.01);
    } else if (preset === "bottom") {
      camera.position.set(0, -span * 1.45, 0.01);
    } else if (preset === "edge") {
      camera.position.set(0, totalH * 1.4, span * 0.95);
    } else {
      camera.position.set(0, span * 0.9, span * 1.15);
    }
    controls.update();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  const isLoadingExact = exactStatus === "loading" && renderMode !== "preview";
  const statusLabel = showingExact
    ? "Exact 3MF"
    : isLoadingExact
      ? `Building 3MF · ${exactProgress.pct}%`
      : exactStatus === "error" && renderMode !== "preview"
        ? "Preview Fallback"
        : "Live Preview";

  const statusClasses = showingExact
    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
    : isLoadingExact
      ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
      : exactStatus === "error" && renderMode !== "preview"
        ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
        : "bg-slate-800 text-slate-300 border-slate-700";

  return (
    <div className="h-full flex flex-col gap-3">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-100">3D Model &amp; Layer Stack</span>
          <span className="font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-[11px]">
            Layer {Math.min(zSliceLayer, maxTotalLayers)} / {maxTotalLayers} (
            {sliceMm.toFixed(2)} mm)
          </span>
          <span className={`font-mono px-2 py-0.5 rounded-full border text-[11px] ${statusClasses}`}>
            {statusLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-md bg-slate-950 border border-slate-800 p-0.5 text-[11px]">
            {(["top", "iso", "bottom", "edge"] as const).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setCameraPreset(preset)}
                className="px-2 py-0.5 rounded capitalize text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
                title={`Jump camera to ${preset} view`}
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-md bg-slate-950 border border-slate-800 p-0.5 text-[11px]">
            {(["auto", "preview", "exact"] as RenderMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setRenderMode(mode)}
                className={`px-2 py-0.5 rounded capitalize transition ${renderMode === mode
                  ? "bg-emerald-500 text-slate-950 font-semibold"
                  : "text-slate-400 hover:text-slate-200"
                  }`}
              >
                {mode === "exact" ? "Exact 3MF" : mode}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-slate-400">
            <span>Z-Slice</span>
            <input
              type="range"
              min="1"
              max={maxTotalLayers}
              value={Math.min(zSliceLayer, maxTotalLayers)}
              onChange={(e) => setZSliceLayer(Number(e.target.value))}
              className="w-32"
            />
          </label>
        </div>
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
          className={`flex-1 min-h-0 relative rounded-lg border overflow-hidden bg-slate-950 transition ${isDraggingFile ? "border-emerald-400" : "border-slate-800"
            }`}
        >
          <div ref={containerRef} className="w-full h-full min-h-[420px]" />

          {isLoadingExact && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 bg-slate-900/92 border border-slate-700/90 rounded-lg px-3.5 py-2 shadow-lg backdrop-blur-sm min-w-[220px] pointer-events-none">
              <div className="flex items-center justify-between gap-3 text-[11px] font-mono text-slate-200 mb-1.5">
                <span>{exactProgress.stage || "Building exact 3MF…"}</span>
                <span className="text-emerald-300 font-semibold">{exactProgress.pct}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-400 transition-all duration-200"
                  style={{ width: `${Math.max(4, Math.min(100, exactProgress.pct))}%` }}
                />
              </div>
            </div>
          )}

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
