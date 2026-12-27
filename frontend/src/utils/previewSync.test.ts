import { describe, expect, it, vi } from "vitest";
import { DebouncedPreviewController } from "./previewSync";

describe("DebouncedPreviewController", () => {
  it("debounces rapid updates and aborts stale in-flight requests", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const resolvers: Array<(v: string) => void> = [];
    const onResult = vi.fn();
    const onError = vi.fn();

    const ctrl = new DebouncedPreviewController<number, string>(
      (param, signal) => {
        signals.push(signal);
        return new Promise<string>((resolve) => {
          resolvers.push(() => resolve(`res-${param}`));
        });
      },
      onResult,
      onError,
      200
    );

    ctrl.schedule(1);
    vi.advanceTimersByTime(50);
    ctrl.schedule(2);
    vi.advanceTimersByTime(50);
    ctrl.schedule(3);
    vi.advanceTimersByTime(200);

    expect(signals.length).toBe(1);

    // Fire a newer request while #1 is still in-flight
    ctrl.schedule(4);
    vi.advanceTimersByTime(200);
    expect(signals.length).toBe(2);
    expect(signals[0].aborted).toBe(true);

    // Late resolution from aborted request #1 must be ignored
    resolvers[0]("stale");
    await Promise.resolve();
    expect(onResult).not.toHaveBeenCalled();

    resolvers[1]("fresh");
    await Promise.resolve();
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith("res-4");

    vi.useRealTimers();
  });
});
