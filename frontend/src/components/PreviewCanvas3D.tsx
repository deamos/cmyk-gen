import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Preview3DGrid } from "../types/cmyk";

interface PreviewCanvas3DProps {
  preview3d: Preview3DGrid | null;
}

export const PreviewCanvas3D: React.FC<PreviewCanvas3DProps> = ({ preview3d }) => {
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
    const width = Math.max(300, container.clientWidth);
    const height = Math.max(360, container.clientHeight || 420);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.setClearColor(0x0b1120, 1);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const maxSpan = Math.max(preview3d.width_mm, preview3d.height_mm, 40);
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.5, maxSpan * 10);
    camera.position.set(0, maxSpan * 0.95, maxSpan * 1.15);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0);

    // Neutral everyday studio lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.75);
    keyLight.position.set(maxSpan, maxSpan * 1.5, maxSpan);
    scene.add(keyLight);

    const gridHelper = new THREE.GridHelper(maxSpan * 1.5, 16, 0x334155, 0x1e293b);
    gridHelper.position.y = -0.1;
    scene.add(gridHelper);

    const sliceMm = Math.min(preview3d.snapped_total_mm, zSliceLayer * preview3d.layer_height_mm);
    const visibleBaseMm = Math.min(preview3d.snapped_base_mm, sliceMm);
    const zVisualScale = 3.0; // subtle Z exaggeration so layer stack reads clearly

    // Solid base slab
    let baseGeo: THREE.BoxGeometry | null = null;
    let baseMat: THREE.MeshStandardMaterial | null = null;
    if (visibleBaseMm > 0) {
      const baseH = visibleBaseMm * zVisualScale;
      baseGeo = new THREE.BoxGeometry(preview3d.width_mm, baseH, preview3d.height_mm);
      baseMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(preview3d.base_color_hex),
        roughness: 0.65,
        metalness: 0.05,
      });
      const baseMesh = new THREE.Mesh(baseGeo, baseMat);
      baseMesh.position.y = baseH / 2;
      scene.add(baseMesh);
    }

    // Top CMYK surface plane with per-vertex heights & simulated RGB colors
    const gw = preview3d.grid_w;
    const gh = preview3d.grid_h;
    const topGeo = new THREE.PlaneGeometry(preview3d.width_mm, preview3d.height_mm, gw - 1, gh - 1);
    topGeo.rotateX(-Math.PI / 2);

    const pos = topGeo.attributes.position;
    const colors = new Float32Array(gw * gh * 3);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const idx = y * gw + x;
        const hMm = Math.min(sliceMm, preview3d.heights_mm[y]?.[x] ?? preview3d.snapped_total_mm);
        pos.setY(idx, Math.max(visibleBaseMm, hMm) * zVisualScale);
        const rgb = preview3d.colors_rgb[y]?.[x] ?? [220, 220, 220];
        colors[idx * 3] = rgb[0] / 255;
        colors[idx * 3 + 1] = rgb[1] / 255;
        colors[idx * 3 + 2] = rgb[2] / 255;
      }
    }
    topGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    topGeo.computeVertexNormals();

    const topMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const topMesh = new THREE.Mesh(topGeo, topMat);
    scene.add(topMesh);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      controls.dispose();
      topGeo.dispose();
      topMat.dispose();
      baseGeo?.dispose();
      baseMat?.dispose();
      renderer.dispose();
    };
  }, [preview3d, zSliceLayer]);

  if (!preview3d) {
    return (
      <div className="min-h-[420px] rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-center text-xs text-slate-400">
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
            className="w-32"
          />
        </label>
      </div>

      {webglError ? (
        <div className="min-h-[400px] rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-center text-xs text-amber-300">
          {webglError}
        </div>
      ) : (
        <div className="relative rounded-lg border border-slate-800 overflow-hidden bg-slate-950">
          <div ref={containerRef} className="w-full h-[400px]" />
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
