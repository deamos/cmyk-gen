import React from "react";
import type { FilamentChannel, SpoolmanSpool } from "../types/cmyk";
import { snapToLayerHeight } from "../utils/sizing";

interface PrintStackPanelProps {
  layerHeightMm: number;
  baseThicknessMm: number;
  baseFilament: FilamentChannel;
  activeFilaments: Record<string, FilamentChannel>;
  spoolmanSpools: SpoolmanSpool[];
  dither: boolean;
  onChangeLayerHeight: (mm: number) => void;
  onChangeBaseThickness: (mm: number) => void;
  onChangeBaseFilament: (ch: FilamentChannel) => void;
  onChangeDither: (val: boolean) => void;
}

const LAYER_CHIPS = [0.04, 0.08, 0.12, 0.16, 0.2];

export const PrintStackPanel: React.FC<PrintStackPanelProps> = ({
  layerHeightMm,
  baseThicknessMm,
  baseFilament,
  activeFilaments,
  spoolmanSpools,
  dither,
  onChangeLayerHeight,
  onChangeBaseThickness,
  onChangeBaseFilament,
  onChangeDither,
}) => {
  const { snappedMm, layers } = snapToLayerHeight(baseThicknessMm, layerHeightMm);
  const matchingActive = Object.values(activeFilaments).find(
    (ch) => ch.color_hex.toUpperCase() === baseFilament.color_hex.toUpperCase()
  );

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-3">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        3. Layer Height &amp; Base
      </h2>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <label className="text-slate-300">Layer Height (mm)</label>
          <input
            type="number"
            step="0.02"
            min="0.04"
            max="0.40"
            value={layerHeightMm}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              if (Number.isFinite(v)) onChangeLayerHeight(Math.max(0.04, Math.min(0.4, v)));
            }}
            className="w-20 text-right text-xs font-mono tabular-nums rounded-md border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1"
          />
        </div>
        <div className="flex flex-wrap gap-1">
          {LAYER_CHIPS.map((lh) => {
            const active = Math.abs(layerHeightMm - lh) < 0.005;
            return (
              <button
                key={lh}
                onClick={() => onChangeLayerHeight(lh)}
                className={`text-[11px] px-2 py-0.5 rounded border font-mono transition ${
                  active
                    ? "border-emerald-500 bg-emerald-500 text-slate-950 font-semibold"
                    : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                }`}
              >
                {lh.toFixed(2)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5 pt-2.5 border-t border-slate-800">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-300">Base Thickness</span>
          <span className="font-mono tabular-nums text-emerald-400">
            {snappedMm.toFixed(2)} mm ({layers}L)
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="3.2"
          step={Math.max(0.04, layerHeightMm)}
          value={baseThicknessMm}
          onChange={(e) => onChangeBaseThickness(parseFloat(e.target.value))}
          className="w-full"
        />
      </div>

      <div className="space-y-1.5 pt-2.5 border-t border-slate-800">
        <label className="block text-xs text-slate-300">Base Filament Color (adds thickness)</label>
        <div className="flex items-center gap-2">
          <select
            value={
              baseFilament.spool_id
                ? `spool:${baseFilament.spool_id}`
                : matchingActive
                ? `role:${matchingActive.role}`
                : "custom"
            }
            onChange={(e) => {
              const val = e.target.value;
              if (val.startsWith("role:")) {
                const role = val.slice(5);
                const ch = activeFilaments[role];
                if (ch) onChangeBaseFilament({ ...ch });
              } else if (val.startsWith("spool:")) {
                const sid = Number(val.slice(6));
                const sp = spoolmanSpools.find((s) => s.id === sid);
                if (sp) {
                  onChangeBaseFilament({
                    role: "base",
                    name: sp.display_name,
                    vendor: sp.vendor,
                    material: sp.material,
                    color_hex: sp.color_hex,
                    transmission_distance: sp.transmission_distance,
                    density: sp.density,
                    spool_id: sp.id,
                    remaining_weight: sp.remaining_weight,
                  });
                }
              }
            }}
            className="flex-1 text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5 min-w-0"
          >
            {Object.values(activeFilaments).map((ch) => (
              <option key={ch.role} value={`role:${ch.role}`}>
                {ch.name} ({ch.color_hex})
              </option>
            ))}
            {spoolmanSpools.map((sp) => (
              <option key={sp.id} value={`spool:${sp.id}`}>
                Spool #{sp.id} {sp.display_name} ({sp.color_hex})
              </option>
            ))}
            <option value="custom">Custom Hex ({baseFilament.color_hex})</option>
          </select>
          <input
            type="color"
            value={baseFilament.color_hex}
            onChange={(e) =>
              onChangeBaseFilament({
                role: "base",
                name: "Custom Base Filament",
                vendor: "",
                material: "PLA",
                color_hex: e.target.value.toUpperCase(),
                transmission_distance: 2.0,
                density: 1.24,
                spool_id: null,
              })
            }
            className="w-8 h-8 rounded-md border border-slate-700 bg-transparent cursor-pointer shrink-0"
          />
        </div>
        <p className="text-[11px] text-slate-400">
          {layers === 0
            ? "Base disabled (0 layers) — color stack starts at Z = 0.00 mm."
            : matchingActive
            ? `Merges with active ${matchingActive.name} (no duplicate filament slot).`
            : "Exported as a dedicated Base filament component."}
        </p>
      </div>

      <label className="flex items-center gap-2 pt-2 border-t border-slate-800 text-xs text-slate-300 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={dither}
          onChange={(e) => onChangeDither(e.target.checked)}
          className="accent-emerald-500 rounded"
        />
        <span>Floyd-Steinberg dithering (smoother gradients)</span>
      </label>
    </section>
  );
};
