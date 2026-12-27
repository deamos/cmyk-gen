import React from "react";
import { mmToScalePct, scalePctToMm } from "../utils/sizing";

interface DimensionsPanelProps {
  unit: "mm" | "pct";
  onUnitChange: (unit: "mm" | "pct") => void;
  lockAspect: boolean;
  onLockAspectChange: (locked: boolean) => void;
  baseWidthMm: number;
  baseHeightMm: number;
  baseTotalMm: number;
  widthMm: number;
  heightMm: number;
  totalThicknessMm: number;
  pixelSizeMm: number;
  aspectRatio: number;
  onChangeWidth: (mm: number) => void;
  onChangeHeight: (mm: number) => void;
  onChangeTotalZ: (mm: number) => void;
  onChangePixelSize: (mm: number) => void;
  onQuickSize: (widthMm: number) => void;
}

export const DimensionsPanel: React.FC<DimensionsPanelProps> = ({
  unit,
  onUnitChange,
  lockAspect,
  onLockAspectChange,
  baseWidthMm,
  baseHeightMm,
  baseTotalMm,
  widthMm,
  heightMm,
  totalThicknessMm,
  pixelSizeMm,
  aspectRatio,
  onChangeWidth,
  onChangeHeight,
  onChangeTotalZ,
  onChangePixelSize,
  onQuickSize,
}) => {
  const dispX = unit === "mm" ? widthMm.toFixed(1) : mmToScalePct(widthMm, baseWidthMm).toFixed(0);
  const dispY = unit === "mm" ? heightMm.toFixed(1) : mmToScalePct(heightMm, baseHeightMm).toFixed(0);
  const dispZ =
    unit === "mm" ? totalThicknessMm.toFixed(2) : mmToScalePct(totalThicknessMm, baseTotalMm).toFixed(0);

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          2. Size &amp; Scale (X / Y / Z)
        </h2>
        <div className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
          <button
            onClick={() => onUnitChange("mm")}
            className={`px-2 py-0.5 rounded font-medium transition ${
              unit === "mm" ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            mm
          </button>
          <button
            onClick={() => onUnitChange("pct")}
            className={`px-2 py-0.5 rounded font-medium transition ${
              unit === "pct" ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            %
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <label className="space-y-1 min-w-0">
          <span className="text-[11px] text-slate-400 block">X Width</span>
          <input
            type="number"
            step={unit === "mm" ? "1" : "5"}
            value={dispX}
            onChange={(e) => {
              const val = parseFloat(e.target.value);
              if (!Number.isFinite(val)) return;
              const nextW = unit === "mm" ? val : scalePctToMm(val, baseWidthMm);
              onChangeWidth(nextW);
              if (lockAspect && aspectRatio > 0) onChangeHeight(Number((nextW / aspectRatio).toFixed(1)));
            }}
            className="w-full text-xs font-mono tabular-nums rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
          />
        </label>
        <label className="space-y-1 min-w-0">
          <span className="text-[11px] text-slate-400 block">Y Height</span>
          <input
            type="number"
            step={unit === "mm" ? "1" : "5"}
            value={dispY}
            onChange={(e) => {
              const val = parseFloat(e.target.value);
              if (!Number.isFinite(val)) return;
              const nextH = unit === "mm" ? val : scalePctToMm(val, baseHeightMm);
              onChangeHeight(nextH);
              if (lockAspect && aspectRatio > 0) onChangeWidth(Number((nextH * aspectRatio).toFixed(1)));
            }}
            className="w-full text-xs font-mono tabular-nums rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
          />
        </label>
        <label className="space-y-1 min-w-0">
          <span className="text-[11px] text-slate-400 block">Z Depth</span>
          <input
            type="number"
            step={unit === "mm" ? "0.08" : "5"}
            value={dispZ}
            onChange={(e) => {
              const val = parseFloat(e.target.value);
              if (!Number.isFinite(val)) return;
              const nextZ = unit === "mm" ? val : scalePctToMm(val, baseTotalMm, 0.08, 30);
              onChangeTotalZ(nextZ);
            }}
            className="w-full text-xs font-mono tabular-nums rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
          />
        </label>
      </div>

      <div className="flex items-center justify-between gap-2 text-xs">
        <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={lockAspect}
            onChange={(e) => onLockAspectChange(e.target.checked)}
            className="accent-emerald-500 rounded"
          />
          <span>Lock X/Y aspect</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-slate-400 font-mono text-[11px]">
          <span>Pitch</span>
          <input
            type="number"
            step="0.05"
            min="0.20"
            max="2.00"
            value={pixelSizeMm}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              if (Number.isFinite(v)) onChangePixelSize(Math.max(0.2, Math.min(2.0, v)));
            }}
            className="w-14 text-right rounded border border-slate-700 bg-slate-950 text-slate-200 px-1.5 py-0.5"
          />
          <span>mm</span>
        </label>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {[100, 150, 180, 220, 256].map((w) => (
          <button
            key={w}
            onClick={() => onQuickSize(w)}
            className="text-[11px] px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-emerald-500/70 transition"
          >
            {w}mm
          </button>
        ))}
      </div>
    </section>
  );
};
