import React, { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  cropProjectImage,
  download3mf,
  fetchPreview,
  getSettings,
  listPresets,
  listSpoolmanSpools,
  recommendCmykFromSpoolman,
  resetProjectCrop,
  uploadProjectImage,
} from "./api/client";
import { DimensionsPanel } from "./components/DimensionsPanel";
import { FilamentPanel } from "./components/FilamentPanel";
import { PreviewCanvas2D } from "./components/PreviewCanvas2D";
import { PreviewCanvas3D } from "./components/PreviewCanvas3D";
import { PrintStackPanel } from "./components/PrintStackPanel";
import { SettingsModal } from "./components/SettingsModal";
import { StatsBar } from "./components/StatsBar";
import { TopBar } from "./components/TopBar";
import type {
  FilamentChannel,
  FilamentPreset,
  PreviewResponse,
  PrintParameters,
  ProjectUploadResponse,
  SettingsOut,
  SpoolmanSpool,
} from "./types/cmyk";
import { DebouncedPreviewController } from "./utils/previewSync";
import { clampTotalThickness } from "./utils/sizing";

const DEFAULT_FILAMENTS: Record<string, FilamentChannel> = {
  cyan: { role: "cyan", name: "Bambu PLA Basic Cyan", vendor: "Bambu Lab", material: "PLA", color_hex: "#0086D6", transmission_distance: 3.5, density: 1.24 },
  magenta: { role: "magenta", name: "Bambu PLA Basic Magenta", vendor: "Bambu Lab", material: "PLA", color_hex: "#EC008C", transmission_distance: 3.0, density: 1.24 },
  yellow: { role: "yellow", name: "Bambu PLA Basic Yellow", vendor: "Bambu Lab", material: "PLA", color_hex: "#F4EE2A", transmission_distance: 6.0, density: 1.24 },
  white: { role: "white", name: "Bambu PLA Jade White", vendor: "Bambu Lab", material: "PLA", color_hex: "#FFFFFF", transmission_distance: 5.0, density: 1.24 },
  black: { role: "black", name: "Bambu PLA Basic Black", vendor: "Bambu Lab", material: "PLA", color_hex: "#1A1A1A", transmission_distance: 0.6, density: 1.24 },
};

export function App() {
  const [settings, setSettings] = useState<SettingsOut | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [presets, setPresets] = useState<FilamentPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState("bambu-pla-basic-cmyk");
  const [source, setSource] = useState<"preset" | "spoolman">("preset");
  const [spoolmanSpools, setSpoolmanSpools] = useState<SpoolmanSpool[]>([]);
  const [materialFilter, setMaterialFilter] = useState("PLA");
  const [isMatching, setIsMatching] = useState(false);
  const [matchWarnings, setMatchWarnings] = useState<string[]>([]);

  const [filaments, setFilaments] = useState<Record<string, FilamentChannel>>(DEFAULT_FILAMENTS);
  const [baseFilament, setBaseFilament] = useState<FilamentChannel>(DEFAULT_FILAMENTS.white);

  const [project, setProject] = useState<ProjectUploadResponse | null>(null);
  const [view, setView] = useState<"2d" | "3d">("2d");

  const [unit, setUnit] = useState<"mm" | "pct">("mm");
  const [lockAspect, setLockAspect] = useState(true);
  const [baseWidthMm, setBaseWidthMm] = useState(120);
  const [baseHeightMm, setBaseHeightMm] = useState(90);
  const [baseTotalMm, setBaseTotalMm] = useState(1.04);
  const [widthMm, setWidthMm] = useState(120);
  const [heightMm, setHeightMm] = useState(90);
  const [totalThicknessMm, setTotalThicknessMm] = useState(1.04);
  const [layerHeightMm, setLayerHeightMm] = useState(0.08);
  const [baseThicknessMm, setBaseThicknessMm] = useState(0.4);
  const [pixelSizeMm, setPixelSizeMm] = useState(0.4);
  const [dither, setDither] = useState(true);
  const [ditherStrength, setDitherStrength] = useState(1.0);
  const [autoContrast, setAutoContrast] = useState(false);
  const [despeckle, setDespeckle] = useState(false);
  const [maxColors, setMaxColors] = useState(16);
  const [saturation, setSaturation] = useState(1.1);
  const [sharpness, setSharpness] = useState(1.0);
  const [borderEnabled, setBorderEnabled] = useState(false);
  const [borderThicknessMm, setBorderThicknessMm] = useState(2.0);
  const [borderHeightMm, setBorderHeightMm] = useState(2.0);
  const [borderColorHex, setBorderColorHex] = useState("#FFFFFF");
  const [borderRadiusMm, setBorderRadiusMm] = useState(0.0);

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Initial load: settings, presets, and Spoolman spools if connected
  useEffect(() => {
    getSettings()
      .then((s) => {
        setSettings(s);
        if (s.spoolman_connected) {
          listSpoolmanSpools().then(setSpoolmanSpools).catch(() => setSpoolmanSpools([]));
        }
      })
      .catch(() => {});

    listPresets()
      .then((list) => {
        setPresets(list);
        const first = list.find((p) => p.id === "bambu-pla-basic-cmyk") || list[0];
        if (first) {
          setSelectedPresetId(first.id);
          setFilaments(first.channels);
          if (first.channels.white) setBaseFilament(first.channels.white);
        }
      })
      .catch(() => {});
  }, []);

  const currentParams: PrintParameters = useMemo(
    () => ({
      width_mm: widthMm,
      height_mm: heightMm,
      total_thickness_mm: clampTotalThickness(totalThicknessMm, baseThicknessMm, layerHeightMm),
      layer_height_mm: layerHeightMm,
      base_thickness_mm: baseThicknessMm,
      pixel_size_mm: pixelSizeMm,
      dither,
      dither_strength: ditherStrength,
      auto_contrast: autoContrast,
      despeckle,
      max_colors: maxColors,
      saturation,
      sharpness,
      border_enabled: borderEnabled,
      border_thickness_mm: borderThicknessMm,
      border_height_mm: borderHeightMm,
      border_color_hex: borderColorHex,
      border_radius_mm: borderRadiusMm,
      filaments,
      base_filament: baseFilament,
    }),
    [
      widthMm,
      heightMm,
      totalThicknessMm,
      baseThicknessMm,
      layerHeightMm,
      pixelSizeMm,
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
      filaments,
      baseFilament,
    ]
  );

  const controllerRef = useRef<DebouncedPreviewController<{ id: string; params: PrintParameters }, PreviewResponse> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new DebouncedPreviewController(
      ({ id, params }, signal) => fetchPreview(id, params, signal),
      (res) => {
        setPreview(res);
        setIsPreviewLoading(false);
        setErrorMsg("");
      },
      (err) => {
        setIsPreviewLoading(false);
        setErrorMsg(err instanceof Error ? err.message : "Preview failed");
      },
      80
    );
  }

  useEffect(() => {
    if (!project) return;
    setIsPreviewLoading(true);
    controllerRef.current?.schedule({ id: project.project_id, params: currentParams });
  }, [project, currentParams]);

  useEffect(() => () => controllerRef.current?.cancel(), []);

  const handleUploadFile = async (file: File) => {
    setErrorMsg("");
    try {
      const uploaded = await uploadProjectImage(file);
      const nextW = 120;
      const nextH = Number((nextW / Math.max(0.1, uploaded.aspect_ratio)).toFixed(1));
      setProject(uploaded);
      setBaseWidthMm(nextW);
      setBaseHeightMm(nextH);
      setBaseTotalMm(totalThicknessMm);
      setWidthMm(nextW);
      setHeightMm(nextH);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Image upload failed");
    }
  };

  const handleApplyCrop = async (crop: { x: number; y: number; w: number; h: number }) => {
    if (!project) return;
    setErrorMsg("");
    try {
      const updated = await cropProjectImage(project.project_id, crop);
      const nextH = Number((widthMm / Math.max(0.1, updated.aspect_ratio)).toFixed(1));
      setProject(updated);
      setHeightMm(nextH);
      setBaseHeightMm(nextH);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Crop failed");
    }
  };

  const handleResetCrop = async () => {
    if (!project) return;
    setErrorMsg("");
    try {
      const updated = await resetProjectCrop(project.project_id);
      const nextH = Number((widthMm / Math.max(0.1, updated.aspect_ratio)).toFixed(1));
      setProject(updated);
      setHeightMm(nextH);
      setBaseHeightMm(nextH);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Reset crop failed");
    }
  };

  const handleSelectPreset = (id: string) => {
    setSelectedPresetId(id);
    const preset = presets.find((p) => p.id === id);
    if (!preset) return;
    setFilaments(preset.channels);
    if (preset.channels.white) setBaseFilament(preset.channels.white);
    setMatchWarnings([]);
  };

  const handleAutoMatch = async () => {
    setIsMatching(true);
    setErrorMsg("");
    try {
      const res = await recommendCmykFromSpoolman(materialFilter);
      const next: Record<string, FilamentChannel> = { ...filaments };
      for (const [role, ch] of Object.entries(res.selected)) {
        if (ch) next[role] = ch;
      }
      setFilaments(next);
      if (next.white) setBaseFilament(next.white);
      setMatchWarnings(res.warnings);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Spoolman auto-match failed");
    } finally {
      setIsMatching(false);
    }
  };

  const handleExport = async () => {
    if (!project) return;
    setIsExporting(true);
    setErrorMsg("");
    try {
      await download3mf(project.project_id, currentParams, project.filename);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Export 3MF failed");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-slate-950 text-slate-100">
      <div className="shrink-0">
        <TopBar
          settings={settings}
          hasProject={Boolean(project)}
          isExporting={isExporting}
          onUploadFile={handleUploadFile}
          onOpenSettings={() => setSettingsOpen(true)}
          onExport={handleExport}
        />
      </div>

      {errorMsg && (
        <div className="shrink-0 mx-4 mt-3 px-3.5 py-2 rounded-lg border border-rose-800/70 bg-rose-950/50 text-xs text-rose-200 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg("")} className="text-rose-300 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 p-3 sm:p-4 w-full overflow-hidden">
        <aside className="w-full lg:w-[340px] shrink-0 lg:h-full overflow-y-auto space-y-3 min-w-0 pr-1">
          <FilamentPanel
            source={source}
            onSourceChange={setSource}
            presets={presets}
            selectedPresetId={selectedPresetId}
            onSelectPreset={handleSelectPreset}
            filaments={filaments}
            onUpdateChannel={(role, patch) =>
              setFilaments((prev) => ({
                ...prev,
                [role]: { ...prev[role], ...patch },
              }))
            }
            spoolmanConnected={Boolean(settings?.spoolman_connected)}
            spoolmanSpools={spoolmanSpools}
            materialFilter={materialFilter}
            onMaterialFilterChange={setMaterialFilter}
            isMatching={isMatching}
            matchWarnings={matchWarnings}
            onAutoMatch={handleAutoMatch}
            onOpenSettings={() => setSettingsOpen(true)}
          />

          <DimensionsPanel
            unit={unit}
            onUnitChange={setUnit}
            lockAspect={lockAspect}
            onLockAspectChange={setLockAspect}
            baseWidthMm={baseWidthMm}
            baseHeightMm={baseHeightMm}
            baseTotalMm={baseTotalMm}
            widthMm={widthMm}
            heightMm={heightMm}
            totalThicknessMm={totalThicknessMm}
            pixelSizeMm={pixelSizeMm}
            aspectRatio={project?.aspect_ratio ?? widthMm / Math.max(1, heightMm)}
            onChangeWidth={setWidthMm}
            onChangeHeight={setHeightMm}
            onChangeTotalZ={(mm) =>
              setTotalThicknessMm(clampTotalThickness(mm, baseThicknessMm, layerHeightMm))
            }
            onChangePixelSize={setPixelSizeMm}
            onQuickSize={(w) => {
              const ar = project?.aspect_ratio ?? widthMm / Math.max(1, heightMm);
              setWidthMm(w);
              setHeightMm(Number((w / ar).toFixed(1)));
            }}
          />

          <PrintStackPanel
            layerHeightMm={layerHeightMm}
            baseThicknessMm={baseThicknessMm}
            baseFilament={baseFilament}
            activeFilaments={filaments}
            spoolmanSpools={spoolmanSpools}
            dither={dither}
            ditherStrength={ditherStrength}
            autoContrast={autoContrast}
            despeckle={despeckle}
            maxColors={maxColors}
            saturation={saturation}
            sharpness={sharpness}
            onChangeLayerHeight={(lh) => {
              setLayerHeightMm(lh);
              setTotalThicknessMm((prev) => clampTotalThickness(prev, baseThicknessMm, lh));
            }}
            onChangeBaseThickness={(bt) => {
              const delta = bt - baseThicknessMm;
              setBaseThicknessMm(bt);
              setTotalThicknessMm((prev) => clampTotalThickness(prev + delta, bt, layerHeightMm));
            }}
            onChangeBaseFilament={setBaseFilament}
            onChangeDither={setDither}
            onChangeDitherStrength={setDitherStrength}
            onChangeAutoContrast={setAutoContrast}
            onChangeDespeckle={setDespeckle}
            onChangeMaxColors={setMaxColors}
            onChangeSaturation={setSaturation}
            onChangeSharpness={setSharpness}
            borderEnabled={borderEnabled}
            borderThicknessMm={borderThicknessMm}
            borderHeightMm={borderHeightMm}
            borderColorHex={borderColorHex}
            borderRadiusMm={borderRadiusMm}
            onChangeBorderEnabled={setBorderEnabled}
            onChangeBorderThickness={setBorderThicknessMm}
            onChangeBorderHeight={setBorderHeightMm}
            onChangeBorderColor={setBorderColorHex}
            onChangeBorderRadius={setBorderRadiusMm}
          />
        </aside>

        <main className="flex-1 min-w-0 lg:h-full flex flex-col gap-3 overflow-hidden">
          <div className="shrink-0 inline-flex self-start rounded-lg border border-slate-800 bg-slate-900 p-1 text-xs">
            <button
              onClick={() => setView("2d")}
              className={`px-3 py-1.5 rounded-md font-medium transition ${
                view === "2d" ? "bg-emerald-500 text-slate-950 font-semibold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              2D Preview &amp; Resize
            </button>
            <button
              onClick={() => setView("3d")}
              className={`px-3 py-1.5 rounded-md font-medium transition ${
                view === "3d" ? "bg-emerald-500 text-slate-950 font-semibold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              3D Model &amp; Layer Stack
            </button>
          </div>

          <section className="flex-1 min-h-0 bg-slate-900 border border-slate-800 rounded-xl p-4 overflow-hidden">
            {view === "2d" ? (
              <PreviewCanvas2D
                originalUrl={project?.original_url ?? null}
                previewDataUrl={preview?.preview_data_url ?? null}
                isPreviewLoading={isPreviewLoading}
                widthMm={widthMm}
                heightMm={heightMm}
                lockAspect={lockAspect}
                layerHeightMm={layerHeightMm}
                buildVolumeX={settings?.build_volume_x ?? 200}
                buildVolumeY={settings?.build_volume_y ?? 200}
                onUploadFile={handleUploadFile}
                onResize={(w, h) => {
                  setWidthMm(w);
                  setHeightMm(h);
                }}
                onApplyCrop={handleApplyCrop}
                onResetCrop={handleResetCrop}
              />
            ) : (
              <PreviewCanvas3D
                projectId={project?.project_id ?? null}
                params={project ? currentParams : null}
                preview3d={preview?.preview_3d ?? null}
                previewDataUrl={preview?.preview_data_url ?? null}
                widthMm={widthMm}
                heightMm={heightMm}
                totalThicknessMm={totalThicknessMm}
                baseThicknessMm={baseThicknessMm}
                layerHeightMm={layerHeightMm}
                baseColorHex={baseFilament.color_hex}
                lockAspect={lockAspect}
                borderEnabled={borderEnabled}
                borderThicknessMm={borderThicknessMm}
                borderHeightMm={borderHeightMm}
                borderColorHex={borderColorHex}
                borderRadiusMm={borderRadiusMm}
                buildVolumeX={settings?.build_volume_x ?? 200}
                buildVolumeY={settings?.build_volume_y ?? 200}
                buildVolumeZ={settings?.build_volume_z ?? 200}
                onResize={(w, h) => {
                  setWidthMm(w);
                  setHeightMm(h);
                }}
                onUploadFile={handleUploadFile}
              />
            )}
          </section>

          <div className="shrink-0">
            <StatsBar
              widthMm={widthMm}
              heightMm={heightMm}
              layerHeightMm={layerHeightMm}
              sourceWidthPx={project?.width_px}
              sourceHeightPx={project?.height_px}
              preview={preview}
            />
          </div>
        </main>
      </div>

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSaved={(next) => {
          setSettings(next);
          if (next.spoolman_connected) {
            listSpoolmanSpools().then(setSpoolmanSpools).catch(() => {});
          }
          setSettingsOpen(false);
        }}
      />

      {isExporting && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Exporting 3MF"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-xl px-6 py-5 shadow-2xl flex flex-col items-center gap-3 text-center max-w-xs w-full">
            <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
            <div>
              <p className="text-sm font-semibold text-slate-100">Exporting 3MF…</p>
              <p className="text-xs text-slate-400 mt-1">
                Building watertight meshes and CMYKW mix settings. Please wait.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
