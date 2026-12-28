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
  signal?: AbortSignal,
  onProgress?: (pct: number, stage: string) => void
): Promise<ArrayBuffer> {
  onProgress?.(10, "Generating 3MF mesh…");
  const resp = await fetch(`/api/projects/${projectId}/export.3mf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    signal,
  });
  if (!resp.ok) throw new Error(await parseError(resp));

  const contentLength = Number(resp.headers.get("content-length") || 0);
  if (!resp.body || !contentLength) {
    onProgress?.(75, "Downloading 3MF…");
    const buf = await resp.arrayBuffer();
    onProgress?.(88, "Parsing meshes…");
    return buf;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  onProgress?.(15, "Downloading 3MF…");

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      const ratio = Math.min(1, received / contentLength);
      onProgress?.(Math.round(15 + ratio * 70), "Downloading 3MF…");
    }
  }

  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress?.(88, "Parsing meshes…");
  return out.buffer;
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
