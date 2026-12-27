export type ResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

export const MIN_DIM_MM = 10;
export const MAX_DIM_MM = 500;

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function mmToScalePct(currentMm: number, baseMm: number): number {
  if (baseMm <= 0) return 100;
  return Number(((currentMm / baseMm) * 100).toFixed(1));
}

export function scalePctToMm(pct: number, baseMm: number, min = MIN_DIM_MM, max = MAX_DIM_MM): number {
  const raw = (pct / 100) * baseMm;
  return Number(clamp(raw, min, max).toFixed(2));
}

export function snapToLayerHeight(
  thicknessMm: number,
  layerHeightMm: number
): { snappedMm: number; layers: number } {
  const lh = clamp(layerHeightMm || 0.08, 0.04, 0.4);
  const layers = Math.max(0, Math.round(Math.max(0, thicknessMm) / lh));
  return {
    layers,
    snappedMm: Number((layers * lh).toFixed(3)),
  };
}

export function clampTotalThickness(
  totalMm: number,
  baseMm: number,
  layerHeightMm: number
): number {
  const lh = clamp(layerHeightMm || 0.08, 0.04, 0.4);
  const { layers: baseLayers } = snapToLayerHeight(baseMm, lh);
  const totalLayers = Math.max(baseLayers + 1, Math.round(Math.max(lh, totalMm) / lh));
  return Number((totalLayers * lh).toFixed(3));
}

export function applyCornerDragDelta(
  handle: ResizeHandle,
  startWidthMm: number,
  startHeightMm: number,
  deltaXMm: number,
  deltaYMm: number,
  lockAspect: boolean
): { widthMm: number; heightMm: number } {
  let nextW = startWidthMm;
  let nextH = startHeightMm;

  const hasE = handle.includes("e");
  const hasW = handle.includes("w");
  const hasS = handle.includes("s");
  const hasN = handle.includes("n");

  if (hasE) nextW = startWidthMm + deltaXMm;
  if (hasW) nextW = startWidthMm - deltaXMm;
  if (hasS) nextH = startHeightMm + deltaYMm;
  if (hasN) nextH = startHeightMm - deltaYMm;

  nextW = clamp(nextW, MIN_DIM_MM, MAX_DIM_MM);
  nextH = clamp(nextH, MIN_DIM_MM, MAX_DIM_MM);

  if (lockAspect && startHeightMm > 0) {
    const aspect = startWidthMm / startHeightMm;
    if ((hasE || hasW) && !(hasN || hasS)) {
      nextH = nextW / aspect;
    } else if ((hasN || hasS) && !(hasE || hasW)) {
      nextW = nextH * aspect;
    } else {
      const relW = Math.abs(nextW - startWidthMm) / startWidthMm;
      const relH = Math.abs(nextH - startHeightMm) / startHeightMm;
      if (relW >= relH) {
        nextH = nextW / aspect;
      } else {
        nextW = nextH * aspect;
      }
    }
    if (nextW > MAX_DIM_MM) {
      nextW = MAX_DIM_MM;
      nextH = nextW / aspect;
    }
    if (nextH > MAX_DIM_MM) {
      nextH = MAX_DIM_MM;
      nextW = nextH * aspect;
    }
    if (nextW < MIN_DIM_MM) {
      nextW = MIN_DIM_MM;
      nextH = nextW / aspect;
    }
    if (nextH < MIN_DIM_MM) {
      nextH = MIN_DIM_MM;
      nextW = nextH * aspect;
    }
  }

  return {
    widthMm: Number(nextW.toFixed(1)),
    heightMm: Number(nextH.toFixed(1)),
  };
}
