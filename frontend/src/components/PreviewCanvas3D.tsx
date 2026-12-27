import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Preview3DGrid } from "../types/cmyk";

interface PreviewCanvas3DProps {
  preview3d: Preview3DGrid | null;
  previewDataUrl: string | null;
}

export const PreviewCanvas3D: React.FC<PreviewCanvas3DProps> = ({
  preview3d,
  previewDataUrl,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [zSliceLayer, setZSliceLayer] = useState<number>(30);
  const [webglError, setWebglError] = useState<string>("");

  useEffect(() => {
    if (preview3d) {
      setZSliceLayer(preview3d.total_layers);
    }
  }, [preview3d?.total_layers]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !preview3d) return;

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
    const maxSpan = Math.max(preview3d.width_mm, preview3d.height_mm, 40);
    const camera = new THREE.PerspectiveCamera(38, init.w / init.h, 0.5, maxSpan * 10);
    camera.position.set(0, maxSpan * 0.85, maxSpan * 1.05);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0);

    // Neutral everyday studio lighting
    scene.add(new THREE.AmbientLight(0xffffff, 1.0));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.6);
    keyLight.position.set(maxSpan, maxSpan * 1.6, maxSpan);
    scene.add(keyLight);

    const gridHelper = new THREE.GridHelper(maxSpan * 1.6, 16, 0x334155, 0x1e293b);
    gridHelper.position.y = -0.05;
    scene.add(gridHelper);

    const sliceMm = Math.min(preview3d.snapped_total_mm, zSliceLayer * preview3d.layer_height_mm);
    const visibleBaseMm = Math.min(preview3d.snapped_base_mm, sliceMm);
    const visibleColorMm = Math.max(0, sliceMm - visibleBaseMm);
    const zVisualScale = 3.0; // subtle Z exaggeration so layer stack reads clearly

    const disposables: Array<{ dispose: () => void }> = [];

    // 1. Solid base slab resting directly on the build plate (y = 0 .. baseH)
    const baseH = visibleBaseMm * zVisualScale;
    if (baseH > 0) {
      const baseGeo = new THREE.BoxGeometry(preview3d.width_mm, baseH, preview3d.height_mm);
      const baseMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(preview3d.base_color_hex),
        roughness: 0.72,
        metalness: 0.05,
      });
      const baseMesh = new THREE.Mesh(baseGeo, baseMat);
      baseMesh.position.y = baseH / 2;
      scene.add(baseMesh);

      // Crisp outline on base slab so thickness reads clearly even on white/black filaments
      const baseEdges = new THREE.EdgesGeometry(baseGeo);
      const baseEdgeMat = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.75 });
      const baseWire = new THREE.LineSegments(baseEdges, baseEdgeMat);
      baseWire.position.y = baseH / 2;
      scene.add(baseWire);

      disposables.push(baseGeo, baseMat, baseEdges, baseEdgeMat);
    }

    // 2. Solid CMYK color stack seated flush on top of the base slab (zero hovering gap!)
    const colorH = visibleColorMm * zVisualScale;
    let loadedTexture: THREE.Texture | null = null;
    if (colorH > 0.01) {
      const colorGeo = new THREE.BoxGeometry(preview3d.width_mm, colorH, preview3d.height_mm);
      const sideMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        roughness: 0.65,
        metalness: 0.0,
      });
      const topMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const bottomMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(preview3d.base_color_hex),
        roughness: 0.7,
      });

      if (previewDataUrl) {
        const loader = new THREE.TextureLoader();
        loadedTexture = loader.load(previewDataUrl);
        loadedTexture.colorSpace = THREE.SRGBColorSpace;
        loadedTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
        loadedTexture.minFilter = THREE.LinearMipmapLinearFilter;
        loadedTexture.magFilter = THREE.LinearFilter;
        topMat.map = loadedTexture;
        topMat.needsUpdate = true;
      }

      // BoxGeometry material order: +X, -X, +Y (top), -Y (bottom), +Z, -Z
      const colorMesh = new THREE.Mesh(colorGeo, [
        sideMat,
        sideMat,
        topMat,
        bottomMat,
        sideMat,
        sideMat,
      ]);
      colorMesh.position.y = baseH + colorH / 2;
      scene.add(colorMesh);

      // Visible seam line separating Base Slab from CMYK Color Stack
      if (baseH > 0) {
        const hw = preview3d.width_mm / 2 + 0.12;
        const hh = preview3d.height_mm / 2 + 0.12;
        const seamPts = [
          new THREE.Vector3(-hw, baseH, -hh),
          new THREE.Vector3(hw, baseH, -hh),
          new THREE.Vector3(hw, baseH, -hh),
          new THREE.Vector3(hw, baseH, hh),
          new THREE.Vector3(hw, baseH, hh),
          new THREE.Vector3(-hw, baseH, hh),
          new THREE.Vector3(-hw, baseH, hh),
          new THREE.Vector3(-hw, baseH, -hh),
        ];
        const seamGeo = new THREE.BufferGeometry().setFromPoints(seamPts);
        const seamMat = new THREE.LineBasicMaterial({ color: 0x34d399 });
        const seamLine = new THREE.LineSegments(seamGeo, seamMat);
        scene.add(seamLine);
        disposables.push(seamGeo, seamMat);
      }

      disposables.push(colorGeo, sideMat, topMat, bottomMat);
    }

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
      controls.dispose();
      loadedTexture?.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, [preview3d, previewDataUrl, zSliceLayer]);

  if (!preview3d) {
    return (
      <div className="min-h-[520px] h-[65vh] rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-center text-xs text-slate-400">
        Upload an image to inspect the 3D model and layer stack.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-100">3D Model &amp; Layer Stack</span>
          <span className="font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-[11px]">
            Layer {zSliceLayer} / {preview3d.total_layers} (
            {(zSliceLayer * preview3d.layer_height_mm).toFixed(2)} mm)
          </span>
        </div>
        <label className="flex items-center gap-2 text-slate-400">
          <span>Z-Slice</span>
          <input
            type="range"
            min="1"
            max={preview3d.total_layers}
            value={zSliceLayer}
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
        <div className="relative rounded-lg border border-slate-800 overflow-hidden bg-slate-950">
          <div ref={containerRef} className="w-full h-[65vh] min-h-[520px]" />
          <div className="absolute bottom-3 left-3 bg-slate-900/90 border border-slate-700 rounded-lg px-3 py-2 text-[11px] font-mono text-slate-300 space-y-0.5 pointer-events-none">
            <div>
              Base: {preview3d.base_layers}L ({preview3d.snapped_base_mm.toFixed(2)} mm) ·{" "}
              {preview3d.base_color_hex}
            </div>
            <div>
              CMYK Stack: {preview3d.color_layers}L (
              {(preview3d.snapped_total_mm - preview3d.snapped_base_mm).toFixed(2)} mm)
            </div>
            <div>Drag to orbit · Scroll to zoom</div>
          </div>
        </div>
      )}
    </div>
  );
};
