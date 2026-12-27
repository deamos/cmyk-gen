import React from "react";
import type { PreviewResponse } from "../types/cmyk";

interface StatsBarProps {
  widthMm: number;
  heightMm: number;
  layerHeightMm: number;
  sourceWidthPx?: number;
  sourceHeightPx?: number;
  preview: PreviewResponse | null;
}

export const StatsBar: React.FC<StatsBarProps> = ({
  widthMm,
  heightMm,
  layerHeightMm,
  sourceWidthPx,
  sourceHeightPx,
  preview,
}) => {
  if (!preview) {
    return (
      <section className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 text-xs text-slate-400">
        Ready — upload any image to generate a CMYK layer preview and export a 3MF file.
      </section>
    );
  }

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
        <span className="font-semibold text-slate-100">
          {widthMm.toFixed(1)} × {heightMm.toFixed(1)} × {preview.snapped_total_mm.toFixed(2)} mm
        </span>
        <span className="text-slate-400">
          {preview.total_layers} layers @ {layerHeightMm.toFixed(2)}mm ({preview.base_layers} base +{" "}
          {preview.color_layers} color)
        </span>
        <span className="text-slate-400">
          {sourceWidthPx && sourceHeightPx ? `Source: ${sourceWidthPx}×${sourceHeightPx}px · ` : ""}
          Grid: {preview.grid_w}×{preview.grid_h} · {preview.active_slot_count} filaments
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
        {preview.filament_estimates
          .filter((e) => e.grams > 0)
          .map((e) => (
            <span
              key={`${e.role}-${e.name}`}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-200"
            >
              <span
                className="w-2.5 h-2.5 rounded-full border border-slate-600"
                style={{ backgroundColor: e.color_hex }}
              />
              <span>
                {e.role.charAt(0).toUpperCase()}: {e.grams.toFixed(1)}g
              </span>
            </span>
          ))}
      </div>
    </section>
  );
};
