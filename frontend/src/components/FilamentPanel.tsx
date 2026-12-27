import React from "react";
import { Loader2, Sparkles } from "lucide-react";
import type { FilamentChannel, FilamentPreset, SpoolmanSpool } from "../types/cmyk";

interface FilamentPanelProps {
  source: "preset" | "spoolman";
  onSourceChange: (src: "preset" | "spoolman") => void;
  presets: FilamentPreset[];
  selectedPresetId: string;
  onSelectPreset: (id: string) => void;
  filaments: Record<string, FilamentChannel>;
  onUpdateChannel: (role: string, patch: Partial<FilamentChannel>) => void;
  spoolmanConnected: boolean;
  spoolmanSpools: SpoolmanSpool[];
  materialFilter: string;
  onMaterialFilterChange: (mat: string) => void;
  isMatching: boolean;
  matchWarnings: string[];
  onAutoMatch: () => void;
  onOpenSettings: () => void;
}

const ROLES: Array<{ key: string; label: string }> = [
  { key: "cyan", label: "Cyan" },
  { key: "magenta", label: "Magenta" },
  { key: "yellow", label: "Yellow" },
  { key: "white", label: "White" },
  { key: "black", label: "Black" },
];

export const FilamentPanel: React.FC<FilamentPanelProps> = ({
  source,
  onSourceChange,
  presets,
  selectedPresetId,
  onSelectPreset,
  filaments,
  onUpdateChannel,
  spoolmanConnected,
  spoolmanSpools,
  materialFilter,
  onMaterialFilterChange,
  isMatching,
  matchWarnings,
  onAutoMatch,
  onOpenSettings,
}) => {
  return (
    <section className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          1. Filament Set
        </h2>
        <div className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
          <button
            onClick={() => onSourceChange("preset")}
            className={`px-2 py-0.5 rounded font-medium transition ${
              source === "preset" ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Presets
          </button>
          <button
            onClick={() => onSourceChange("spoolman")}
            className={`px-2 py-0.5 rounded font-medium transition ${
              source === "spoolman" ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Spoolman
          </button>
        </div>
      </div>

      {source === "preset" ? (
        <div className="space-y-1.5">
          <label className="block text-xs text-slate-400">Standard CMYK Kit</label>
          <select
            value={selectedPresetId}
            onChange={(e) => onSelectPreset(e.target.value)}
            className="w-full text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2.5 py-2 focus:outline-none focus:border-emerald-500"
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      ) : !spoolmanConnected ? (
        <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 text-xs space-y-2">
          <p className="text-slate-400">Connect your Spoolman instance to auto-select filaments from your inventory.</p>
          <button
            onClick={onOpenSettings}
            className="text-xs font-medium px-2.5 py-1.5 rounded-md bg-slate-800 text-emerald-400 border border-slate-700 hover:bg-slate-700"
          >
            Configure Spoolman
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <select
              value={materialFilter}
              onChange={(e) => onMaterialFilterChange(e.target.value)}
              className="flex-1 text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
            >
              <option value="PLA">Material: PLA only</option>
              <option value="PETG">Material: PETG only</option>
              <option value="ALL">Material: Any</option>
            </select>
            <button
              onClick={onAutoMatch}
              disabled={isMatching}
              className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-50 shrink-0"
            >
              {isMatching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
              Auto-Match
            </button>
          </div>
          {matchWarnings.length > 0 && (
            <div className="text-[11px] text-amber-300 bg-amber-950/40 border border-amber-800/50 rounded-md px-2 py-1.5 space-y-0.5">
              {matchWarnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        {ROLES.map(({ key, label }) => {
          const ch = filaments[key];
          if (!ch) return null;
          return (
            <div
              key={key}
              className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <input
                    type="color"
                    value={ch.color_hex}
                    onChange={(e) => onUpdateChannel(key, { color_hex: e.target.value.toUpperCase() })}
                    className="w-5 h-5 rounded border border-slate-700 bg-transparent cursor-pointer shrink-0"
                    title={`Pick ${label} color`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100 truncate">
                      {ch.spool_id ? `#${ch.spool_id} ` : ""}
                      {ch.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {label} · {ch.color_hex}
                    </div>
                  </div>
                </div>
                {ch.match_score != null ? (
                  <span className="shrink-0 text-[11px] font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800/60">
                    {Math.round(ch.match_score)}%
                  </span>
                ) : (
                  <label className="shrink-0 flex items-center gap-1 text-[10px] font-mono text-slate-400">
                    TD
                    <input
                      type="number"
                      step="0.2"
                      min="0.2"
                      max="20"
                      value={ch.transmission_distance}
                      onChange={(e) =>
                        onUpdateChannel(key, {
                          transmission_distance: Math.max(0.2, parseFloat(e.target.value) || 1.0),
                        })
                      }
                      className="w-12 text-right bg-slate-900 border border-slate-700 rounded px-1 py-0.5 text-slate-200"
                    />
                  </label>
                )}
              </div>

              {source === "spoolman" && spoolmanConnected && spoolmanSpools.length > 0 && (
                <select
                  value={ch.spool_id ?? ""}
                  onChange={(e) => {
                    const sid = Number(e.target.value);
                    const spool = spoolmanSpools.find((s) => s.id === sid);
                    if (spool) {
                      onUpdateChannel(key, {
                        name: spool.display_name,
                        vendor: spool.vendor,
                        material: spool.material,
                        color_hex: spool.color_hex,
                        density: spool.density,
                        transmission_distance: spool.transmission_distance,
                        spool_id: spool.id,
                        remaining_weight: spool.remaining_weight,
                        match_score: null,
                      });
                    }
                  }}
                  className="w-full text-[11px] rounded border border-slate-800 bg-slate-900 text-slate-300 px-2 py-1"
                >
                  <option value="">Override {label} spool…</option>
                  {spoolmanSpools.map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      #{sp.id} {sp.display_name} ({sp.remaining_weight}g)
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
