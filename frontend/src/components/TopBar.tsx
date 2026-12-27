import React, { useRef } from "react";
import { Download, Loader2, Settings, Upload } from "lucide-react";
import type { SettingsOut } from "../types/cmyk";

interface TopBarProps {
  settings: SettingsOut | null;
  hasProject: boolean;
  isExporting: boolean;
  onUploadFile: (file: File) => void;
  onOpenSettings: () => void;
  onExport: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  settings,
  hasProject,
  isExporting,
  onUploadFile,
  onOpenSettings,
  onExport,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <header className="bg-slate-900 border-b border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-lg border border-slate-700 bg-slate-950 flex items-center justify-center shrink-0">
          <svg viewBox="0 0 36 36" className="w-7 h-7" aria-hidden="true">
            <circle cx="14" cy="14" r="8" fill="#0086D6" fillOpacity="0.85" />
            <circle cx="22" cy="14" r="8" fill="#EC008C" fillOpacity="0.85" />
            <circle cx="18" cy="22" r="8" fill="#F4EE2A" fillOpacity="0.85" />
          </svg>
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-base font-semibold text-slate-100 leading-none">CMYK-Gen</h1>
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
              Open Source
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5 truncate">
            Image → CMYK 3MF 3D Print Generator
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/*,.heic,.avif,.webp,.bmp,.tiff,.gif,.png,.jpg,.jpeg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onUploadFile(file);
            e.target.value = "";
          }}
        />
        <button
          onClick={() => fileRef.current?.click()}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 transition"
        >
          <Upload className="w-3.5 h-3.5" />
          Upload Image
        </button>

        <button
          onClick={onOpenSettings}
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 hover:border-emerald-500/60 transition"
          title="Configure Spoolman URL"
        >
          <span
            className={`w-2 h-2 rounded-full ${
              settings?.spoolman_connected ? "bg-emerald-400" : "bg-slate-500"
            }`}
          />
          <span>
            {settings?.spoolman_connected
              ? `Spoolman v${settings.spoolman_version}`
              : "Spoolman Offline"}
          </span>
        </button>

        <button
          onClick={onOpenSettings}
          className="p-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-white hover:border-slate-500 transition"
          aria-label="Settings"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          onClick={onExport}
          disabled={!hasProject || isExporting}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed transition"
        >
          {isExporting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          Export 3MF
        </button>
      </div>
    </header>
  );
};
