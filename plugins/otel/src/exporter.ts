import type { Configuration } from "./config.ts";
import type { Metrics } from "./metrics.ts";
import {
  encodeSpan,
  metricsBody,
  spanId,
  tracesBody,
  traceId,
  type Resource,
  type Span,
} from "./otlp.ts";

/** Sends one JSON body to a path below the collector; resolves with the HTTP status, throws when nothing was answered. */
export type Post = (path: string, body: string) => Promise<number>;

/** A request carries at most 16 KiB with its headers; the body keeps well inside it. */
const BODY_BYTES = 12_000;
/** Requests one run end may make, and the time it may spend (the host gives an observation 30 s). */
const POSTS = 8;
const BUDGET_MS = 28_000;
/** After a failure the collector is left alone this long: a run end must not wait on a dead host each time. */
export const RETRY_MS = 30_000;

export interface Stats {
  exportedSpans: number;
  exportedRuns: number;
  unsampledRuns: number;
  droppedSpans: number;
  failures: number;
  /** Failures since the last success. */
  streak: number;
  lastAtMs: number | null;
  /** What the last attempt answered, or why it failed. */
  lastDetail: string;
  lastOk: boolean | null;
}

/** The bounded queue of finished spans and what became of them. */
export class Exporter {
  private readonly queue: string[] = [];
  private pendingRuns = 0;
  private retryAt = 0;
  private unwarned = 0;
  readonly stats: Stats = {
    exportedSpans: 0,
    exportedRuns: 0,
    unsampledRuns: 0,
    droppedSpans: 0,
    failures: 0,
    streak: 0,
    lastAtMs: null,
    lastDetail: "nothing exported yet",
    lastOk: null,
  };

  constructor(
    private readonly now: () => number,
    private readonly warn: (message: string) => void,
  ) {}

  get queued(): number {
    return this.queue.length;
  }

  /** Whether the next flush would be skipped because the collector failed a moment ago. */
  get waiting(): boolean {
    return this.now() < this.retryAt;
  }

  /** Adds a finished run's spans; past the bound the oldest spans are dropped and counted. */
  enqueue(spans: readonly Span[], limit: number): void {
    if (spans.length === 0) return void (this.stats.unsampledRuns += 1);
    this.pendingRuns += 1;
    for (const span of spans) this.queue.push(encodeSpan(span));
    const over = this.queue.length - limit;
    if (over > 0) {
      this.queue.splice(0, over);
      this.stats.droppedSpans += over;
      this.unwarned += over;
    }
  }

  private record(ok: boolean, detail: string): void {
    this.stats.lastAtMs = this.now();
    this.stats.lastOk = ok;
    this.stats.lastDetail = detail;
    if (ok) {
      this.stats.streak = 0;
      this.retryAt = 0;
      return;
    }
    this.stats.failures += 1;
    this.stats.streak += 1;
    this.retryAt = this.now() + RETRY_MS;
  }

  private async send(post: Post, path: string, body: string, what: string): Promise<boolean> {
    try {
      const status = await post(path, body);
      if (status >= 200 && status < 300) {
        this.record(true, `HTTP ${status}, ${what}`);
        return true;
      }
      this.record(false, `the collector answered HTTP ${status}`);
    } catch (error) {
      this.record(false, error instanceof Error ? error.message.slice(0, 160) : "request failed");
    }
    return false;
  }

  /** Exports what is queued (and the counters) until the queue is empty, a request fails or the budget is spent. */
  async flush(
    post: Post,
    config: Configuration,
    resource: Resource,
    metrics: Metrics,
    startedAtMs: number,
  ): Promise<void> {
    if (this.unwarned > 0) {
      this.warn(
        `OpenTelemetry: dropped ${this.unwarned} span${this.unwarned === 1 ? "" : "s"}; the queue holds ${config.queueSpans} and the collector did not take them.`,
      );
      this.unwarned = 0;
    }
    if (this.waiting) return;
    const timeoutMs = config.timeoutSeconds * 1000;
    const failedBefore = this.stats.streak;
    for (let posts = 0; this.queue.length > 0 && posts < POSTS; posts++) {
      if (this.now() - startedAtMs + timeoutMs > BUDGET_MS) return;
      let count = 0;
      let bytes = Buffer.byteLength(tracesBody(resource, []));
      while (count < this.queue.length) {
        const size = Buffer.byteLength(this.queue[count] ?? "") + 1;
        if (count > 0 && bytes + size > BODY_BYTES) break;
        bytes += size;
        count += 1;
      }
      const batch = this.queue.slice(0, count);
      const what = `${count} span${count === 1 ? "" : "s"}`;
      if (!(await this.send(post, config.tracesPath, tracesBody(resource, batch), what))) {
        if (failedBefore === 0)
          this.warn(
            `OpenTelemetry: ${this.stats.lastDetail}; spans are kept until the queue is full.`,
          );
        return;
      }
      this.queue.splice(0, count);
      this.stats.exportedSpans += count;
    }
    if (this.pendingRuns > 0 && this.queue.length === 0) {
      this.stats.exportedRuns += this.pendingRuns;
      this.pendingRuns = 0;
    }
    if (config.exportMetrics && metrics.size > 0)
      await this.send(
        post,
        config.metricsPath,
        metricsBody(resource, metrics.startMs, this.now(), metrics.snapshot()),
        "metrics",
      );
  }

  /** The panel's Test connection: one small span, whatever the backoff; a success lifts the backoff. */
  async test(post: Post, config: Configuration, resource: Resource): Promise<string> {
    const at = this.now();
    const span: Span = {
      traceId: traceId(),
      spanId: spanId(),
      name: "sypi.connection.test",
      kind: 1,
      startMs: at,
      endMs: at,
      attributes: { "sypi.test": true },
    };
    const ok = await this.send(
      post,
      config.tracesPath,
      tracesBody(resource, [encodeSpan(span)]),
      "connection test",
    );
    return ok ? "The collector accepted a test span." : `Test failed: ${this.stats.lastDetail}.`;
  }
}
