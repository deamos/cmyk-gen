import React, { useEffect, useState } from "react";
import { CheckCircle2, Loader2, X, XCircle } from "lucide-react";
import { updateSettings } from "../api/client";
import type { SettingsOut } from "../types/cmyk";

interface SettingsModalProps {
  open: boolean;
  settings: SettingsOut | null;
  onClose: () => void;
  onSaved: (next: SettingsOut) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  onClose,
  onSaved,
}) => {
  const [url, setUrl] = useState(settings?.spoolman_url ?? "");
  const [buildX, setBuildX] = useState(settings?.build_volume_x ?? 200);
  const [buildY, setBuildY] = useState(settings?.build_volume_y ?? 200);
  const [buildZ, setBuildZ] = useState(settings?.build_volume_z ?? 200);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setUrl(settings?.spoolman_url ?? "");
      setBuildX(settings?.build_volume_x ?? 200);
      setBuildY(settings?.build_volume_y ?? 200);
      setBuildZ(settings?.build_volume_z ?? 200);
      setError("");
    }
  }, [open, settings]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const updated = await updateSettings({
        spoolman_url: url.trim(),
        build_volume_x: Math.max(50, Math.min(1000, buildX || 200)),
        build_volume_y: Math.max(50, Math.min(1000, buildY || 200)),
        build_volume_z: Math.max(50, Math.min(1000, buildZ || 200)),
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-md w-full p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Spoolman Connection Settings</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          Connections are proxied server-side via <code className="text-emerald-400">/api/spoolman/*</code>{" "}
          so local HTTP Spoolman servers work seamlessly from a hosted browser session.
        </p>

        <form onSubmit={handleSave} className="space-y-3">
          <label className="block space-y-1">
            <span className="text-xs text-slate-300">Spoolman Server URL</span>
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://192.168.1.100:7912"
              className="w-full text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-3 py-2 focus:outline-none focus:border-emerald-500"
            />
          </label>

          {settings && (
            <div className="flex items-center gap-2 text-xs px-3 py-2 rounded-lg border border-slate-800 bg-slate-950">
              {settings.spoolman_connected ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-emerald-300">
                    Connected to Spoolman v{settings.spoolman_version}
                  </span>
                </>
              ) : (
                <>
                  <XCircle className="w-4 h-4 text-slate-500 shrink-0" />
                  <span className="text-slate-400 truncate">
                    {settings.spoolman_error || "Not connected"}
                  </span>
                </>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-slate-800 space-y-2">
            <div className="text-xs font-medium text-slate-200">Workspace Build Volume (mm)</div>
            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">X Bed</span>
                <input
                  type="number"
                  min="50"
                  max="1000"
                  step="10"
                  value={buildX}
                  onChange={(e) => setBuildX(parseFloat(e.target.value) || 200)}
                  className="w-full text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">Y Bed</span>
                <input
                  type="number"
                  min="50"
                  max="1000"
                  step="10"
                  value={buildY}
                  onChange={(e) => setBuildY(parseFloat(e.target.value) || 200)}
                  className="w-full text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400 block">Z Height</span>
                <input
                  type="number"
                  min="50"
                  max="1000"
                  step="10"
                  value={buildZ}
                  onChange={(e) => setBuildZ(parseFloat(e.target.value) || 200)}
                  className="w-full text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 px-2 py-1.5"
                />
              </label>
            </div>
          </div>

          {error && <p className="text-xs text-rose-400">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save &amp; Test
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
