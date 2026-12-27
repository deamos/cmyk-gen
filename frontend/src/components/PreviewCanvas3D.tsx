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
  const [zScale, setZScale] = useState<1 | 3>(1);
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
    const zVisualScale = zScale;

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
    const loadedTextures: THREE.Texture[] = [];
    if (colorH > 0.01) {
      const colorGeo = new THREE.BoxGeometry(preview3d.width_mm, colorH, preview3d.height_mm);
      const loader = new THREE.TextureLoader();

      const makeSideMat = (dataUrl: string | undefined, fallbackHex: string) => {
        if (!dataUrl) {
          return new THREE.MeshStandardMaterial({
            color: new THREE.Color(fallbackHex),
            roughness: 0.65,
            metalness: 0.0,
          });
        }
        const tex = loader.load(dataUrl);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        loadedTextures.push(tex);
        return new THREE.MeshBasicMaterial({ map: tex });
      };

      const fallbackSideHex =
        preview3d.border_enabled && (preview3d.border_thickness_mm ?? 0) > 0
          ? preview3d.border_color_hex || "#e2e8f0"
          : "#cbd5e1";

      const st = preview3d.side_textures;
      const matEast = makeSideMat(st?.east, fallbackSideHex);   // +X
      const matWest = makeSideMat(st?.west, fallbackSideHex);   // -X
      const matSouth = makeSideMat(st?.south, fallbackSideHex); // +Z
      const matNorth = makeSideMat(st?.north, fallbackSideHex); // -Z

      const topMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const bottomMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(preview3d.base_color_hex),
        roughness: 0.7,
      });

      if (previewDataUrl) {
        const topTex = loader.load(previewDataUrl);
        topTex.colorSpace = THREE.SRGBColorSpace;
        topTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        topTex.minFilter = THREE.LinearMipmapLinearFilter;
        topTex.magFilter = THREE.LinearFilter;
        topMat.map = topTex;
        topMat.needsUpdate = true;
        loadedTextures.push(topTex);
      }

      // BoxGeometry material order: +X (east), -X (west), +Y (top), -Y (bottom), +Z (south), -Z (north)
      const colorMesh = new THREE.Mesh(colorGeo, [
        matEast,
        matWest,
        topMat,
        bottomMat,
        matSouth,
        matNorth,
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

      disposables.push(colorGeo, matEast, matWest, matSouth, matNorth, topMat, bottomMat);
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
      loadedTextures.forEach((t) => t.dispose());
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, [preview3d, previewDataUrl, zSliceLayer, zScale]);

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
        <div className="flex flex-wrap items-center gap-3 text-slate-400">
          <div className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
            <button
              onClick={() => setZScale(1)}
              className={`px-2 py-0.5 rounded font-medium transition ${
                zScale === 1 ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
              }`}
              title="True 1:1 physical proportions"
            >
              1× True
            </button>
            <button
              onClick={() => setZScale(3)}
              className={`px-2 py-0.5 rounded font-medium transition ${
                zScale === 3 ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
              }`}
              title="Exaggerate Z height 3× to inspect layers"
            >
              3× Z
            </button>
          </div>
          <label className="flex items-center gap-2">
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
