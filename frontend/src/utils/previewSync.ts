export class DebouncedPreviewController<TParams, TResult> {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private abortController: AbortController | null = null;
  private seq = 0;

  constructor(
    private readonly fetcher: (params: TParams, signal: AbortSignal) => Promise<TResult>,
    private readonly onResult: (result: TResult) => void,
    private readonly onError: (err: unknown) => void,
    private readonly debounceMs = 200
  ) {}

  schedule(params: TParams): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run(params);
    }, this.debounceMs);
  }

  private run(params: TParams): void {
    if (this.abortController) {
      this.abortController.abort();
    }
    const controller = new AbortController();
    this.abortController = controller;
    const currentSeq = ++this.seq;

    this.fetcher(params, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || currentSeq !== this.seq) return;
        this.onResult(res);
      })
      .catch((err) => {
        if (controller.signal.aborted || currentSeq !== this.seq) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        this.onError(err);
      });
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
}
