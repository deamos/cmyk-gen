import React, { useRef, useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { applyCornerDragDelta, type ResizeHandle } from "../utils/sizing";

interface PreviewCanvas2DProps {
  originalUrl: string | null;
  previewDataUrl: string | null;
  isPreviewLoading: boolean;
  widthMm: number;
  heightMm: number;
  lockAspect: boolean;
  layerHeightMm: number;
  onUploadFile: (file: File) => void;
  onResize: (widthMm: number, heightMm: number) => void;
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
  onUploadFile,
  onResize,
}) => {
  const [splitPct, setSplitPct] = useState(50);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    handle: ResizeHandle;
    startX: number;
    startY: number;
    startW: number;
    startH: number;
    pxPerMm: number;
  } | null>(null);

  // Compute display frame size scaled proportionally to use the larger preview stage cleanly
  const maxStageW = 920;
  const maxStageH = 620;
  const pxPerMm = Math.min(maxStageW / Math.max(widthMm, 60), maxStageH / Math.max(heightMm, 60), 5.0);
  const frameW = Math.max(160, Math.min(maxStageW, widthMm * pxPerMm));
  const frameH = Math.max(120, Math.min(maxStageH, heightMm * pxPerMm));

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
        className={`checker-bg min-h-[420px] rounded-lg border-2 border-dashed flex flex-col items-center justify-center p-8 text-center cursor-pointer transition ${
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
          Supports JPG, PNG, WEBP, GIF, BMP, TIFF, AVIF, HEIC (up to 25 MB)
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-100">2D Simulated Print Preview</span>
          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-mono text-[11px]">
            CMYK Print Sim · {layerHeightMm.toFixed(2)}mm
          </span>
          {isPreviewLoading && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Updating…
            </span>
          )}
        </div>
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
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={onDrop}
        className={`checker-bg relative min-h-[62vh] rounded-lg border flex items-center justify-center p-10 overflow-hidden select-none transition ${
          isDraggingFile ? "border-emerald-400" : "border-slate-800"
        }`}
      >
        <div
          className="relative border-2 border-emerald-400 shadow-2xl"
          style={{ width: `${frameW}px`, height: `${frameH}px` }}
        >
          <div className="absolute -top-6 left-1/2 -translate-x-1/2 text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-100 whitespace-nowrap">
            {widthMm.toFixed(1)} mm
          </div>
          <div className="absolute top-1/2 -left-16 -translate-y-1/2 -rotate-90 text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-100 whitespace-nowrap">
            {heightMm.toFixed(1)} mm
          </div>

          {/* Simulated 3MF print layer (full background) */}
          <img
            src={previewDataUrl || originalUrl}
            alt="Simulated CMYK 3MF preview"
            className="w-full h-full object-fill block pointer-events-none"
            draggable={false}
          />

          {/* Original image clipped to left side of split */}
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

          {/* Split line & labels */}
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

          {/* Draggable corner & edge handles */}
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
        </div>
      </div>
    </div>
  );
};
