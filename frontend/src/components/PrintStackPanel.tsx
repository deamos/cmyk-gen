import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import type { FilamentChannel, SpoolmanSpool } from "../types/cmyk";
import { snapToLayerHeight } from "../utils/sizing";

interface PrintStackPanelProps {
  layerHeightMm: number;
  baseThicknessMm: number;
  baseFilament: FilamentChannel;
  activeFilaments: Record<string, FilamentChannel>;
  spoolmanSpools: SpoolmanSpool[];
  dither: boolean;
  ditherStrength: number;
  autoContrast: boolean;
  despeckle: boolean;
  maxColors: number;
  saturation: number;
  sharpness: number;
  borderEnabled: boolean;
  borderThicknessMm: number;
  borderHeightMm: number;
  borderColorHex: string;
  borderRadiusMm: number;
  onChangeLayerHeight: (mm: number) => void;
  onChangeBaseThickness: (mm: number) => void;
  onChangeBaseFilament: (ch: FilamentChannel) => void;
  onChangeDither: (val: boolean) => void;
  onChangeDitherStrength: (val: number) => void;
  onChangeAutoContrast: (val: boolean) => void;
  onChangeDespeckle: (val: boolean) => void;
  onChangeMaxColors: (count: number) => void;
  onChangeSaturation: (val: number) => void;
  onChangeSharpness: (val: number) => void;
  onChangeBorderEnabled: (val: boolean) => void;
  onChangeBorderThickness: (mm: number) => void;
  onChangeBorderHeight: (mm: number) => void;
  onChangeBorderColor: (hex: string) => void;
  onChangeBorderRadius: (mm: number) => void;
}

const LAYER_CHIPS = [0.04, 0.08, 0.12, 0.16, 0.2];

export const PrintStackPanel: React.FC<PrintStackPanelProps> = ({
  layerHeightMm,
  baseThicknessMm,
  baseFilament,
  activeFilaments,
  spoolmanSpools,
  dither,
  ditherStrength,
  autoContrast,
  despeckle,
  maxColors,
  saturation,
  sharpness,
  borderEnabled,
  borderThicknessMm,
  borderHeightMm,
  borderColorHex,
  borderRadiusMm,
  onChangeLayerHeight,
  onChangeBaseThickness,
  onChangeBaseFilament,
  onChangeDither,
  onChangeDitherStrength,
  onChangeAutoContrast,
  onChangeDespeckle,
  onChangeMaxColors,
  onChangeSaturation,
  onChangeSharpness,
  onChangeBorderEnabled,
  onChangeBorderThickness,
  onChangeBorderHeight,
  onChangeBorderColor,
  onChangeBorderRadius,
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [search, setSearch] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    if (dropdownOpen) document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [dropdownOpen]);

  const { snappedMm, layers } = snapToLayerHeight(baseThicknessMm, layerHeightMm);
  const matchingActive = Object.values(activeFilaments).find(
    (ch) => ch.color_hex.toUpperCase() === baseFilament.color_hex.toUpperCase()
  );

  const q = search.trim().toLowerCase();
  const activeList = Object.values(activeFilaments).filter(
    (ch) => !q || ch.name.toLowerCase().includes(q) || ch.color_hex.toLowerCase().includes(q)
  );
  const spoolList = spoolmanSpools.filter(
    (sp) =>
      !q ||
      sp.display_name.toLowerCase().includes(q) ||
      sp.color_hex.toLowerCase().includes(q) ||
      `#${sp.id}`.includes(q)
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
          {/* Custom swatch dropdown */}
          <div ref={dropdownRef} className="relative flex-1 min-w-0">
            <button
              type="button"
              onClick={() => setDropdownOpen((o) => !o)}
              className="w-full flex items-center justify-between gap-2 text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2.5 py-1.5 hover:border-slate-500 transition"
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className="w-4 h-4 rounded-full border border-slate-500 shrink-0"
                  style={{ backgroundColor: baseFilament.color_hex }}
                />
                <span className="truncate">
                  {baseFilament.spool_id ? `#${baseFilament.spool_id} ` : ""}
                  {baseFilament.name}
                </span>
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>

            {dropdownOpen && (
              <div className="absolute left-0 right-0 bottom-full mb-1 z-40 rounded-lg border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
                <div className="p-2 border-b border-slate-800 flex items-center gap-1.5 bg-slate-950">
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter spools or colors…"
                    className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
                    autoFocus
                  />
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/60">
                  {activeList.length > 0 && (
                    <div className="p-1">
                      <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Active CMYK Set
                      </div>
                      {activeList.map((ch) => (
                        <button
                          key={`active-${ch.role}`}
                          type="button"
                          onClick={() => {
                            onChangeBaseFilament({ ...ch });
                            setDropdownOpen(false);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs text-left hover:bg-slate-800 transition"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-4 h-4 rounded-full border border-slate-500 shrink-0"
                              style={{ backgroundColor: ch.color_hex }}
                            />
                            <span className="truncate text-slate-100">{ch.name}</span>
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                            {ch.color_hex}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {spoolList.length > 0 && (
                    <div className="p-1">
                      <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Spoolman Inventory
                      </div>
                      {spoolList.map((sp) => (
                        <button
                          key={`spool-${sp.id}`}
                          type="button"
                          onClick={() => {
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
                            setDropdownOpen(false);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs text-left hover:bg-slate-800 transition"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-4 h-4 rounded-full border border-slate-500 shrink-0"
                              style={{ backgroundColor: sp.color_hex }}
                            />
                            <span className="truncate text-slate-100">
                              #{sp.id} {sp.display_name}
                            </span>
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                            {sp.remaining_weight}g
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {activeList.length === 0 && spoolList.length === 0 && (
                    <div className="p-3 text-center text-xs text-slate-500">No matching filaments</div>
                  )}
                </div>
              </div>
            )}
          </div>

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
            title="Pick custom base hex color"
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

      {/* Solid Color Border Controls */}
      <div className="space-y-2.5 pt-2.5 border-t border-slate-800">
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={borderEnabled}
              onChange={(e) => onChangeBorderEnabled(e.target.checked)}
              className="accent-emerald-500 rounded"
            />
            <span>Solid Color Border</span>
          </label>
          {borderEnabled && (
            <input
              type="color"
              value={borderColorHex}
              onChange={(e) => onChangeBorderColor(e.target.value.toUpperCase())}
              className="w-7 h-7 rounded border border-slate-700 bg-transparent cursor-pointer"
              title="Border filament color"
            />
          )}
        </div>

        {borderEnabled && (
          <div className="space-y-2 pl-1">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">Thickness</span>
                <span className="font-mono tabular-nums text-slate-200">{borderThicknessMm.toFixed(1)} mm</span>
              </div>
              <input
                type="range"
                min="0"
                max="15"
                step="0.5"
                value={borderThicknessMm}
                onChange={(e) => onChangeBorderThickness(parseFloat(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">Border Height</span>
                <span className="font-mono tabular-nums text-slate-200">{borderHeightMm.toFixed(1)} mm</span>
              </div>
              <input
                type="range"
                min="0"
                max="10"
                step="0.2"
                value={borderHeightMm}
                onChange={(e) => onChangeBorderHeight(parseFloat(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">Corner Radius</span>
                <span className="font-mono tabular-nums text-slate-200">{borderRadiusMm.toFixed(1)} mm</span>
              </div>
              <input
                type="range"
                min="0"
                max="25"
                step="0.5"
                value={borderRadiusMm}
                onChange={(e) => onChangeBorderRadius(parseFloat(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Color Hex</span>
              <span className="font-mono text-slate-200">{borderColorHex}</span>
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2 pt-2.5 border-t border-slate-800">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-300">Mixed Colors</span>
          <span className="font-mono tabular-nums text-emerald-400">{maxColors} colors</span>
        </div>
        <input
          type="range"
          min="4"
          max="48"
          step="2"
          value={maxColors}
          onChange={(e) => onChangeMaxColors(Number(e.target.value))}
          className="w-full"
        />
        <div className="flex flex-wrap gap-1">
          {[8, 16, 24, 32, 48].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => onChangeMaxColors(n)}
              className={`text-[11px] px-2 py-0.5 rounded border font-mono transition ${
                maxColors === n
                  ? "border-emerald-500 bg-emerald-500 text-slate-950 font-semibold"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
              }`}
            >
              {n}
            </button>
          ))}
        </div>

        <div className="space-y-1 pt-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300">Color Vibrance</span>
            <span className="font-mono tabular-nums text-emerald-400">{Math.round(saturation * 100)}%</span>
          </div>
          <input
            type="range"
            min="0.6"
            max="1.8"
            step="0.05"
            value={saturation}
            onChange={(e) => onChangeSaturation(parseFloat(e.target.value))}
            className="w-full"
          />
        </div>

        <div className="space-y-1 pt-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300">Sharpness</span>
            <span className="font-mono tabular-nums text-emerald-400">{Math.round(sharpness * 100)}%</span>
          </div>
          <input
            type="range"
            min="0"
            max="2.5"
            step="0.05"
            value={sharpness}
            onChange={(e) => onChangeSharpness(parseFloat(e.target.value))}
            className="w-full"
          />
        </div>
      </div>

      <div className="space-y-2 pt-2 border-t border-slate-800">
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoContrast}
            onChange={(e) => onChangeAutoContrast(e.target.checked)}
            className="accent-emerald-500 rounded"
          />
          <span>Auto-contrast (richer blacks &amp; highlights)</span>
        </label>
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dither}
              onChange={(e) => onChangeDither(e.target.checked)}
              className="accent-emerald-500 rounded"
            />
            <span>Floyd-Steinberg dithering</span>
            {dither && (
              <span className="ml-auto font-mono text-[11px] text-emerald-400">
                {Math.round(ditherStrength * 100)}%
              </span>
            )}
          </label>
          {dither && (
            <input
              type="range"
              min="0.1"
              max="1"
              step="0.05"
              value={ditherStrength}
              onChange={(e) => onChangeDitherStrength(parseFloat(e.target.value))}
              className="w-full"
            />
          )}
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={despeckle}
            onChange={(e) => onChangeDespeckle(e.target.checked)}
            className="accent-emerald-500 rounded"
          />
          <span>Despeckle 1-px islands (faster slicing)</span>
        </label>
      </div>
    </section>
  );
};
