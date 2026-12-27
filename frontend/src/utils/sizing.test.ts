import { describe, expect, it } from "vitest";
import {
  applyCornerDragDelta,
  clampTotalThickness,
  mmToScalePct,
  scalePctToMm,
  snapToLayerHeight,
} from "./sizing";

describe("sizing utilities", () => {
  it("preserves aspect ratio on corner drag when locked", () => {
    const res = applyCornerDragDelta("se", 120, 90, 40, 10, true);
    expect(res.widthMm).toBe(160);
    expect(res.heightMm).toBeCloseTo(120, 1);

    const nw = applyCornerDragDelta("nw", 120, 90, -20, -15, true);
    expect(nw.widthMm).toBe(140);
    expect(nw.heightMm).toBeCloseTo(105, 1);
  });

  it("allows independent X and Y resizing when aspect lock is off", () => {
    const res = applyCornerDragDelta("se", 120, 90, 30, -20, false);
    expect(res.widthMm).toBe(150);
    expect(res.heightMm).toBe(70);
  });

  it("clamps corner drag within [10, 500] mm", () => {
    const small = applyCornerDragDelta("se", 20, 20, -50, -50, false);
    expect(small.widthMm).toBe(10);
    expect(small.heightMm).toBe(10);

    const big = applyCornerDragDelta("ne", 480, 480, 100, -100, false);
    expect(big.widthMm).toBe(500);
    expect(big.heightMm).toBe(500);
  });

  it("converts mm and percentage scale bidirectionally", () => {
    expect(mmToScalePct(150, 100)).toBe(150);
    expect(scalePctToMm(150, 100)).toBe(150);
  });

  it("snaps base thickness to layer height and enforces at least one color layer", () => {
    expect(snapToLayerHeight(0.5, 0.08)).toEqual({ layers: 6, snappedMm: 0.48 });
    expect(snapToLayerHeight(0.0, 0.08)).toEqual({ layers: 0, snappedMm: 0 });
    expect(clampTotalThickness(0.32, 0.4, 0.08)).toBe(0.48);
  });
});
