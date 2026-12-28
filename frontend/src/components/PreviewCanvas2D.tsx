import React, { useEffect, useRef, useState } from "react";
import { Check, Crop, Loader2, Maximize2, RotateCcw, Upload, X, ZoomIn, ZoomOut } from "lucide-react";
import { applyCornerDragDelta, type ResizeHandle } from "../utils/sizing";

interface PreviewCanvas2DProps {
  originalUrl: string | null;
  previewDataUrl: string | null;
  isPreviewLoading: boolean;
  widthMm: number;
  heightMm: number;
  lockAspect: boolean;
  layerHeightMm: number;
  buildVolumeX: number;
  buildVolumeY: number;
  onUploadFile: (file: File) => void;
  onResize: (widthMm: number, heightMm: number) => void;
  onApplyCrop: (crop: { x: number; y: number; w: number; h: number }) => void;
  onResetCrop: () => void;
}

const HANDLES: Array<{ id: ResizeHandle; cls: string; cursor: string }> = [
  { id: "nw", cls: "-top-2 -left-2", cursor: "cursor-nwse-resize" },
  { id: "ne", cls: "-top-2 -right-2", cursor: "cursor-nesw-resize" },
  { id: "sw", cls: "-bottom-2 -left-2", cursor: "cursor-nesw-resize" },
  { id: "se", cls: "-bottom-2 -right-2", cursor: "cursor-nwse-resize" },
  { id: "n", cls: "-top-2 left-1/2 -translate-x-1/2", cursor: "cursor-ns-resize" },
  { id: "s", cls: "-bottom-2 left-1/2 -translate-x-1/2", cursor: "cursor-ns-resize" },
  { id: "w", cls: "top-1/2 -left-2 -translate-y-1/2", cursor: "cursor-ew-resize" },
  { id: "e", cls: "top-1/2 -right-2 -translate-y-1/2", cursor: "cursor-ew-resize" },
];

export const PreviewCanvas2D: React.FC<PreviewCanvas2DProps> = ({
  originalUrl,
  previewDataUrl,
  isPreviewLoading,
  widthMm,
  heightMm,
  lockAspect,
  layerHeightMm,
  buildVolumeX,
  buildVolumeY,
  onUploadFile,
  onResize,
  onApplyCrop,
  onResetCrop,
}) => {
  const [splitPct, setSplitPct] = useState(50);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [cropBox, setCropBox] = useState({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const [zoom, setZoom] = useState(1.0);
  const [stageSize, setStageSize] = useState({ w: 960, h: 680 });
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      setStageSize({
        w: Math.max(320, el.clientWidth - 96),
        h: Math.max(280, el.clientHeight - 88),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [originalUrl]);

  const dragRef = useRef<{
    handle: ResizeHandle;
    startX: number;
    startY: number;
    startW: number;
    startH: number;
    pxPerMm: number;
  } | null>(null);

  const cropDragRef = useRef<{
    corner: "nw" | "ne" | "sw" | "se" | "move";
    startX: number;
    startY: number;
    startBox: { x: number; y: number; w: number; h: number };
    frameW: number;
    frameH: number;
  } | null>(null);

  // Scale proportionally against a FIXED build-plate reference fitted dynamically to the viewport
  // (multiplied by user zoom), so dragging resize handles visibly grows/shrinks the print on the bed!
  const bedX = Math.max(100, buildVolumeX || 200);
  const bedY = Math.max(100, buildVolumeY || 200);
  const refW = Math.max(bedX, widthMm);
  const refH = Math.max(bedY, heightMm);
  const basePxPerMm = Math.min(stageSize.w / refW, stageSize.h / refH);
  const pxPerMm = basePxPerMm * zoom;
  const bedFrameW = bedX * pxPerMm;
  const bedFrameH = bedY * pxPerMm;
  const frameW = Math.max(36, widthMm * pxPerMm);
  const frameH = Math.max(36, heightMm * pxPerMm);
  const exceedsBed = widthMm > bedX + 0.05 || heightMm > bedY + 0.05;

  const adjustZoom = (next: number) =>
    setZoom(Math.round(Math.max(0.4, Math.min(4.0, next)) * 100) / 100);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  if (!originalUrl) {
    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={onDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`checker-bg h-full min-h-[420px] rounded-lg border-2 border-dashed flex flex-col items-center justify-center p-8 text-center cursor-pointer transition ${
          isDraggingFile ? "border-emerald-400 bg-emerald-950/20" : "border-slate-700 hover:border-slate-500"
        }`}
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
        <p className="text-xs text-slate-400 mt-1">
          Supports JPG, PNG, WEBP, GIF, BMP, TIFF, AVIF, HEIC (up to 25 MB, lossless import)
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col gap-3">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-100">2D Simulated Print Preview</span>
          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-mono text-[11px]">
            CMYK Print Sim · {layerHeightMm.toFixed(2)}mm
          </span>
          {!cropMode ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setCropBox({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
                  setCropMode(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-slate-800 text-slate-200 hover:border-emerald-500 transition"
              >
                <Crop className="w-3.5 h-3.5" />
                Crop
              </button>
              <button
                type="button"
                onClick={onResetCrop}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200 hover:border-slate-500 transition"
                title="Reset to uncropped original upload"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Crop
              </button>
            </>
          ) : (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onApplyCrop(cropBox);
                  setCropMode(false);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 text-slate-950 font-semibold hover:bg-emerald-400 transition"
              >
                <Check className="w-3.5 h-3.5" />
                Apply Crop
              </button>
              <button
                type="button"
                onClick={() => setCropMode(false)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700 transition"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
            </div>
          )}
          {isPreviewLoading && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Updating…
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center rounded-md bg-slate-950 border border-slate-800 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => adjustZoom(zoom - 0.25)}
              className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
              title="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1.0)}
              className="px-2 py-0.5 font-mono tabular-nums text-slate-200 hover:text-emerald-300 transition min-w-[46px]"
              title="Reset zoom to fit build plate"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => adjustZoom(zoom + 0.25)}
              className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
              title="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1.0)}
              className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
              title="Fit to window"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {!cropMode && (
            <label className="flex items-center gap-2 text-slate-400">
              <span>Original / Print Split</span>
              <input
                type="range"
                min="0"
                max="100"
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                className="w-28 sm:w-36"
              />
              <span className="font-mono tabular-nums w-8 text-right text-slate-200">{splitPct}%</span>
            </label>
          )}
        </div>
      </div>

      <div
        ref={stageRef}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey || zoom !== 1.0) {
            e.preventDefault();
            adjustZoom(zoom + (e.deltaY < 0 ? 0.15 : -0.15));
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={onDrop}
        className={`checker-bg flex-1 min-h-0 relative rounded-lg border flex items-center justify-center p-10 select-none transition ${
          zoom > 1.0 ? "overflow-auto" : "overflow-hidden"
        } ${isDraggingFile ? "border-emerald-400" : "border-slate-800"}`}
      >
        <div
          className="relative flex items-center justify-center border border-dashed border-slate-600/70 rounded-sm bg-slate-950/20"
          style={{ width: `${bedFrameW}px`, height: `${bedFrameH}px` }}
        >
          <span className="absolute -bottom-5 right-0 text-[10px] font-mono text-slate-500 whitespace-nowrap pointer-events-none">
            Build Plate: {bedX} × {bedY} mm
          </span>
          <div
            className={`relative border-2 shadow-2xl shrink-0 ${
              exceedsBed ? "border-amber-400" : "border-emerald-400"
            }`}
            style={{ width: `${frameW}px`, height: `${frameH}px` }}
          >
            <div
              className={`absolute -top-6 left-1/2 -translate-x-1/2 text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-slate-900 border whitespace-nowrap ${
                exceedsBed ? "border-amber-400 text-amber-300" : "border-slate-700 text-slate-100"
              }`}
            >
              {widthMm.toFixed(1)} mm{exceedsBed ? " (!)" : ""}
            </div>
            <div
              className={`absolute top-1/2 -left-16 -translate-y-1/2 -rotate-90 text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-slate-900 border whitespace-nowrap ${
                exceedsBed ? "border-amber-400 text-amber-300" : "border-slate-700 text-slate-100"
              }`}
            >
              {heightMm.toFixed(1)} mm
            </div>

          {cropMode ? (
            <>
              <img
                src={originalUrl}
                alt="Original source image for cropping"
                className="w-full h-full object-fill block pointer-events-none"
                draggable={false}
              />
              {/* Dark dimmed mask outside crop box */}
              <div
                className="absolute border-2 border-amber-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.65)] cursor-move touch-none"
                style={{
                  left: `${cropBox.x * 100}%`,
                  top: `${cropBox.y * 100}%`,
                  width: `${cropBox.w * 100}%`,
                  height: `${cropBox.h * 100}%`,
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  cropDragRef.current = {
                    corner: "move",
                    startX: e.clientX,
                    startY: e.clientY,
                    startBox: { ...cropBox },
                    frameW,
                    frameH,
                  };
                }}
                onPointerMove={(e) => {
                  const d = cropDragRef.current;
                  if (!d) return;
                  const dx = (e.clientX - d.startX) / d.frameW;
                  const dy = (e.clientY - d.startY) / d.frameH;
                  if (d.corner === "move") {
                    setCropBox({
                      x: Math.max(0, Math.min(1 - d.startBox.w, d.startBox.x + dx)),
                      y: Math.max(0, Math.min(1 - d.startBox.h, d.startBox.y + dy)),
                      w: d.startBox.w,
                      h: d.startBox.h,
                    });
                    return;
                  }
                  let { x, y, w, h } = d.startBox;
                  if (d.corner.includes("w")) {
                    const nx = Math.max(0, Math.min(x + w - 0.08, x + dx));
                    w = x + w - nx;
                    x = nx;
                  }
                  if (d.corner.includes("e")) {
                    w = Math.max(0.08, Math.min(1 - x, w + dx));
                  }
                  if (d.corner.includes("n")) {
                    const ny = Math.max(0, Math.min(y + h - 0.08, y + dy));
                    h = y + h - ny;
                    y = ny;
                  }
                  if (d.corner.includes("s")) {
                    h = Math.max(0.08, Math.min(1 - y, h + dy));
                  }
                  setCropBox({ x, y, w, h });
                }}
                onPointerUp={() => {
                  cropDragRef.current = null;
                }}
              >
                {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                  <div
                    key={corner}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      e.currentTarget.parentElement?.setPointerCapture(e.pointerId);
                      cropDragRef.current = {
                        corner,
                        startX: e.clientX,
                        startY: e.clientY,
                        startBox: { ...cropBox },
                        frameW,
                        frameH,
                      };
                    }}
                    className={`absolute w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-slate-950 ${
                      corner.includes("n") ? "-top-2" : "-bottom-2"
                    } ${corner.includes("w") ? "-left-2" : "-right-2"} ${
                      corner === "nw" || corner === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize"
                    }`}
                  />
                ))}
              </div>
            </>
          ) : (
            <>
              <img
                src={previewDataUrl || originalUrl}
                alt="Simulated CMYK 3MF preview"
                className="w-full h-full object-fill block pointer-events-none"
                draggable={false}
              />
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ width: `${splitPct}%` }}
              >
                <img
                  src={originalUrl}
                  alt="Original source image"
                  className="max-w-none block"
                  style={{ width: `${frameW}px`, height: `${frameH}px`, objectFit: "fill" }}
                  draggable={false}
                />
              </div>
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-emerald-400 pointer-events-none"
                style={{ left: `${splitPct}%` }}
              >
                <span className="absolute top-2 -left-14 text-[10px] px-1.5 py-0.5 rounded bg-slate-950/85 border border-slate-700 text-slate-200 whitespace-nowrap">
                  Original
                </span>
                <span className="absolute top-2 left-2 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500 text-slate-950 font-semibold whitespace-nowrap">
                  3MF Sim
                </span>
              </div>
              {HANDLES.map((h) => (
                <div
                  key={h.id}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    dragRef.current = {
                      handle: h.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      startW: widthMm,
                      startH: heightMm,
                      pxPerMm,
                    };
                  }}
                  onPointerMove={(e) => {
                    if (!dragRef.current) return;
                    const { handle, startX, startY, startW, startH, pxPerMm: scale } = dragRef.current;
                    const dxMm = (e.clientX - startX) / Math.max(0.5, scale);
                    const dyMm = (e.clientY - startY) / Math.max(0.5, scale);
                    const next = applyCornerDragDelta(handle, startW, startH, dxMm, dyMm, lockAspect);
                    onResize(next.widthMm, next.heightMm);
                  }}
                  onPointerUp={() => {
                    dragRef.current = null;
                  }}
                  className={`absolute w-3.5 h-3.5 rounded-full bg-emerald-400 border-2 border-slate-950 shadow-md hover:scale-125 transition-transform touch-none z-20 ${h.cls} ${h.cursor}`}
                  title={`Drag ${h.id.toUpperCase()} handle to resize`}
                />
              ))}
            </>
          )}
          </div>
        </div>
      </div>
    </div>
  );
};
