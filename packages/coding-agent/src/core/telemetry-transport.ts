import { randomUUID } from "node:crypto";
import type { TelemetryProjection } from "./telemetry-projection.ts";

// Telemetry payload decision, kept with the code that builds it: every event
// carries only the event name, an ISO timestamp, the product version, the
// platform and architecture, coarse counts from the projection, and an
// anonymous distinct id. The distinct id is a random UUID generated in this
// process; it is derived from nothing about the machine or the user and it is
// never persisted. No source code, file content, path, prompt, model output,
// command text, environment variable, or credential-shaped value is ever
// included.

const DEFAULT_ENDPOINT = "https://us.i.posthog.com";
const DEFAULT_MAX_QUEUE = 512;
const DEFAULT_FLUSH_INTERVAL_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_DRAIN_TIMEOUT_MS = 500;

export interface TelemetryTransportOptions {
  /** PostHog project key. Absent or empty makes the transport fully inert. */
  readonly projectKey?: string;
  /** Live opt-in gate; telemetry is off by default until this returns true. */
  readonly consent: () => boolean;
  /** Offline gate; when true, telemetry does nothing regardless of key. */
  readonly offline: () => boolean;
  /** Product version attached to every event. */
  readonly version: string;
  /** Ingest endpoint. Defaults to the PostHog US batch endpoint. */
  readonly endpoint?: string;
  /** Bounded queue cap; the oldest event is dropped on overflow. */
  readonly maxQueue?: number;
  /** Flush interval while the queue is active. */
  readonly flushIntervalMs?: number;
  /** Abort timeout for a single batch request. */
  readonly requestTimeoutMs?: number;
  /** Cap on how long drain() waits for a crash-path flush. */
  readonly drainTimeoutMs?: number;
  /** Injectable clock for deterministic timestamps. */
  readonly now?: () => number;
  /** Injectable fetch for tests. Defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
  /** Injectable distinct id; defaults to a fresh random UUID. */
  readonly installId?: string;
}

export interface TelemetryTransport {
  /** True when a project key is configured; consent and offline are still checked per event. */
  readonly active: boolean;
  /**
   * Enqueue one projection for batch delivery. Synchronous, never throws,
   * never blocks: without a key, without consent, or offline it is a no-op.
   */
  record(projection: TelemetryProjection): boolean;
  /** Send the queued batch now. Resolves when the request settles or fails silently. */
  flush(): Promise<void>;
  /** Flush with a hard timeout, for crash paths that exit afterwards. */
  drain(): Promise<void>;
  /** Stop the flush timer. A pending flush is left to settle. */
  dispose(): void;
}

interface PostHogBatchEvent {
  readonly event: string;
  readonly distinct_id: string;
  readonly timestamp: string;
  readonly properties: Record<string, unknown>;
}

interface PostHogBatchRequest {
  readonly api_key: string;
  readonly batch: readonly PostHogBatchEvent[];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function isActiveKey(projectKey: string | undefined): projectKey is string {
  return projectKey !== undefined && projectKey.trim() !== "";
}

export function createTelemetryTransport(options: TelemetryTransportOptions): TelemetryTransport {
  const projectKey = options.projectKey;
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const maxQueue = options.maxQueue ?? DEFAULT_MAX_QUEUE;
  const flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const fetchFn = options.fetchFn ?? fetch;
  const installId = options.installId ?? randomUUID();
  const version = options.version;
  const consent = options.consent;
  const offline = options.offline;

  // Inert transport: no key means no queue, no timer, no network, no state.
  // This branch constructs nothing but the frozen object itself.
  if (!isActiveKey(projectKey)) {
    return Object.freeze({
      active: false,
      record: () => false,
      flush: async () => undefined,
      drain: async () => undefined,
      dispose: () => undefined,
    });
  }

  const queue: PostHogBatchEvent[] = [];
  const key = projectKey;
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let flushing: Promise<void> | undefined;

  function enqueue(event: PostHogBatchEvent): void {
    if (queue.length >= maxQueue) {
      queue.shift();
    }
    queue.push(event);
    if (flushTimer === undefined) {
      // The timer is unref'ed so telemetry never holds the process open, and
      // it starts only after the first event is actually queued.
      flushTimer = setInterval(() => {
        void flush();
      }, flushIntervalMs);
      flushTimer.unref();
    }
  }

  async function sendBatch(events: readonly PostHogBatchEvent[]): Promise<void> {
    const body: PostHogBatchRequest = { api_key: key, batch: events };
    try {
      const response = await fetchFn(`${endpoint}/batch/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      await response.arrayBuffer();
    } catch {
      // Telemetry failure is silent by design: a failed batch must never
      // surface to the user or fail a command.
    }
  }

  async function flush(): Promise<void> {
    if (flushing !== undefined) return flushing;
    const events = queue.splice(0);
    if (events.length === 0) {
      return undefined;
    }
    flushing = sendBatch(events).finally(() => {
      flushing = undefined;
    });
    return flushing;
  }

  async function drain(): Promise<void> {
    if (queue.length === 0) return undefined;
    await Promise.race([flush(), delay(drainTimeoutMs)]);
  }

  function dispose(): void {
    if (flushTimer !== undefined) {
      clearInterval(flushTimer);
      flushTimer = undefined;
    }
  }

  function buildEvent(projection: TelemetryProjection): PostHogBatchEvent {
    return {
      event: projection.event,
      distinct_id: installId,
      timestamp: new Date(now()).toISOString(),
      properties: {
        ...projection.properties,
        version,
        platform: process.platform,
        arch: process.arch,
      },
    };
  }

  return Object.freeze({
    active: true,
    record(projection: TelemetryProjection): boolean {
      try {
        if (!consent() || offline()) return false;
        enqueue(buildEvent(projection));
        return true;
      } catch {
        return false;
      }
    },
    flush,
    drain,
    dispose,
  });
}
