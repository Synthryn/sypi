export interface StreamingRenderGateOptions {
  readonly intervalMs: number;
  readonly now?: () => number;
}

export class StreamingRenderGate<T> {
  private readonly apply: (value: T) => void;
  private readonly requestRender: () => void;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private pending: T | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastFlushAt = Number.NEGATIVE_INFINITY;

  constructor(
    apply: (value: T) => void,
    requestRender: () => void,
    options: StreamingRenderGateOptions,
  ) {
    this.apply = apply;
    this.requestRender = requestRender;
    this.intervalMs = Math.max(0, options.intervalMs);
    this.now = options.now ?? (() => performance.now());
  }

  enqueue(value: T): void {
    this.pending = value;
    if (this.timer !== undefined) return;

    const elapsed = this.now() - this.lastFlushAt;
    const delay = Math.max(0, this.intervalMs - elapsed);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const next = this.pending;
      this.pending = undefined;
      if (next === undefined) return;
      this.lastFlushAt = this.now();
      this.apply(next);
      this.requestRender();
    }, delay);
  }

  flush(value: T): void {
    this.cancelTimer();
    this.pending = undefined;
    this.lastFlushAt = this.now();
    this.apply(value);
    this.requestRender();
  }

  clear(): void {
    this.cancelTimer();
    this.pending = undefined;
    this.lastFlushAt = Number.NEGATIVE_INFINITY;
  }

  private cancelTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
