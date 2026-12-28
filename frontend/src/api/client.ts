import type {
  CmykRecommendationResponse,
  FilamentPreset,
  PreviewResponse,
  PrintParameters,
  ProjectUploadResponse,
  SettingsOut,
  SpoolmanSpool,
} from "../types/cmyk";

async function parseError(resp: Response): Promise<string> {
  try {
    const data = await resp.json();
    return data.detail || data.error || `HTTP ${resp.status}`;
  } catch {
    return `HTTP ${resp.status}`;
  }
}

export async function getSettings(): Promise<SettingsOut> {
  const resp = await fetch("/api/settings");
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function updateSettings(payload: {
  spoolman_url?: string;
  build_volume_x?: number;
  build_volume_y?: number;
  build_volume_z?: number;
}): Promise<SettingsOut> {
  const resp = await fetch("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function listPresets(): Promise<FilamentPreset[]> {
  const resp = await fetch("/api/presets");
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function listSpoolmanSpools(): Promise<SpoolmanSpool[]> {
  const resp = await fetch("/api/spoolman/spools");
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function recommendCmykFromSpoolman(
  material_filter?: string,
  include_empty = false
): Promise<CmykRecommendationResponse> {
  const resp = await fetch("/api/spoolman/recommend-cmyk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ material_filter: material_filter || null, include_empty }),
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function uploadProjectImage(file: File): Promise<ProjectUploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const resp = await fetch("/api/projects", {
    method: "POST",
    body: formData,
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function fetchPreview(
  projectId: string,
  params: PrintParameters,
  signal?: AbortSignal
): Promise<PreviewResponse> {
  const resp = await fetch(`/api/projects/${projectId}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    signal,
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function cropProjectImage(
  projectId: string,
  crop: { x: number; y: number; w: number; h: number }
): Promise<ProjectUploadResponse> {
  const resp = await fetch(`/api/projects/${projectId}/crop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(crop),
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function resetProjectCrop(projectId: string): Promise<ProjectUploadResponse> {
  const resp = await fetch(`/api/projects/${projectId}/reset-crop`, {
    method: "POST",
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.json();
}

export async function fetch3mfBytes(
  projectId: string,
  params: PrintParameters,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const resp = await fetch(`/api/projects/${projectId}/export.3mf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    signal,
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  return resp.arrayBuffer();
}

export async function download3mf(
  projectId: string,
  params: PrintParameters,
  originalFilename: string
): Promise<void> {
  const resp = await fetch(`/api/projects/${projectId}/export.3mf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!resp.ok) throw new Error(await parseError(resp));
  const blob = await resp.blob();
  const stem = originalFilename.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "") || "cmyk-print";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${stem}-cmyk.3mf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
