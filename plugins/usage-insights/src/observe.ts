import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import type { Configuration, Price } from "./config.ts";
import { dayKey, hourOf, type Bucket, type Store } from "./store.ts";

/** Calls and answers waiting for their other half; bounded so a lost event cannot grow them. */
const PENDING = 256;

function priceOf(prices: readonly Price[], model: string): Price | undefined {
  const exact = prices.find((price) => price.model === model);
  if (exact) return exact;
  return prices
    .filter((price) => price.model.endsWith("*") && model.startsWith(price.model.slice(0, -1)))
    .toSorted((a, b) => b.model.length - a.model.length)[0];
}

/** A call's cost in USD: what the provider reported, else the configured price, else null. */
export function costOf(
  prices: readonly Price[],
  model: string,
  usage: NonNullable<PluginObserverInput["usage"]>,
): number | null {
  if (usage.costUsd !== null) return usage.costUsd;
  const price = priceOf(prices, model);
  if (!price) return null;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(usage.cachedInputTokens ?? 0, input);
  return (
    ((input - cached) * price.input +
      cached * (price.cachedInput ?? price.input) +
      (usage.outputTokens ?? 0) * price.output) /
    1_000_000
  );
}

const remember = (map: Map<string, number>, key: string, at: number) => {
  map.set(key, at);
  if (map.size > PENDING) map.delete(map.keys().next().value as string);
};

/** Turns the host's observer events into the ledger's counters; times are the moments the events arrive. */
export class Recorder {
  private readonly requested = new Map<string, number>();
  private readonly asking = new Map<string, number>();
  private readonly started = new Map<string, number>();
  /** The model each session last used: a failed request does not say which model it was for. */
  private readonly lastModel = new Map<string, string>();

  private readonly store: Store;
  private readonly project: string;
  private readonly now: () => number;

  constructor(store: Store, project: string, now: () => number = Date.now) {
    this.store = store;
    this.project = project;
    this.now = now;
  }

  /** Counts one event; true when the ledger changed and was written. */
  record(event: PluginObserverInput, config: Configuration): boolean {
    if (!config.enabled || event.context.kind !== "operation") return false;
    const { scope } = event.context;
    const at =
      event.phase === "model.usage" ? (event.usage?.finishedAtMs ?? this.now()) : this.now();
    const related = event.relatedId ?? event.eventId;
    /** Notes the event and its session; false when it was counted before. */
    const fresh = () => {
      if (!this.store.fresh(event.eventId)) return false;
      // A start is not written by itself, so the ledger may have been read again since: note it once more.
      this.store.touch(scope.sessionId, this.project, this.started.get(scope.runId) ?? at);
      this.store.touch(scope.sessionId, this.project, at);
      return true;
    };
    if (event.phase === "model.requested" || event.phase === "run.started") {
      if (!fresh()) return false;
      if (event.phase === "model.requested") remember(this.requested, related, at);
      else remember(this.started, scope.runId, at);
      return false;
    }
    return this.store.update(
      config.retainDays,
      () => fresh() && this.apply(event, config, scope, at, related),
    );
  }

  /** Adds one event to the counters; false when it is not one that is counted. */
  private apply(
    event: PluginObserverInput,
    config: Configuration,
    scope: { readonly sessionId: string; readonly runId: string },
    at: number,
    related: string,
  ): boolean {
    const bucket = this.store.bucket(dayKey(at, config.utc), this.project);
    switch (event.phase) {
      case "model.completed":
        this.modelEnded(bucket, event, scope.sessionId);
        break;
      case "model.usage":
        this.usage(bucket, event, scope.sessionId, at, config);
        break;
      case "tool.finished":
        this.tool(bucket, event);
        break;
      case "approval.waiting":
        remember(this.asking, related, at);
        bucket.approvals.asked += 1;
        break;
      case "approval.resolved":
        this.answered(bucket, event, related, at);
        break;
      case "compaction.waiting":
        bucket.compactions += 1;
        break;
      case "child.finished":
      case "child.failed":
        bucket.children += 1;
        if (event.phase === "child.failed") bucket.childrenFailed += 1;
        break;
      case "run.blocked":
        bucket.blocked += 1;
        break;
      case "run.settled":
        bucket.runs += 1;
        bucket.runMs += Math.max(0, at - (this.started.get(scope.runId) ?? at));
        this.started.delete(scope.runId);
        break;
      default:
        return false;
    }
    return true;
  }

  private modelEnded(bucket: Bucket, event: PluginObserverInput, session: string): void {
    if (event.outcome !== "failed" && event.outcome !== "cancelled") return;
    const req = this.store.req(bucket, this.lastModel.get(session) ?? "unknown", "unknown");
    if (event.outcome === "failed") req.failed += 1;
    else req.cancelled += 1;
  }

  private usage(
    bucket: Bucket,
    event: PluginObserverInput,
    session: string,
    at: number,
    config: Configuration,
  ): void {
    const { usage } = event;
    if (!usage) return;
    const req = this.store.req(bucket, usage.modelId, usage.provider);
    const usd = costOf(config.prices, usage.modelId, usage);
    req.n += 1;
    req.input += usage.inputTokens ?? 0;
    req.output += usage.outputTokens ?? 0;
    req.cacheRead += usage.cachedInputTokens ?? 0;
    req.cacheWrite += usage.cacheWriteTokens ?? 0;
    req.usd += usd ?? 0;
    if (usd === null) req.unpriced += 1;
    const began = this.requested.get(event.relatedId ?? "");
    if (began !== undefined && at >= began) {
      req.ms += at - began;
      req.timed += 1;
      req.slowest = Math.max(req.slowest, at - began);
    }
    const hour = hourOf(at, config.utc);
    bucket.hours[hour] = (bucket.hours[hour] ?? 0) + 1;
    this.lastModel.set(session, usage.modelId);
    this.store.touch(session, this.project, at, 1);
  }

  private tool(bucket: Bucket, event: PluginObserverInput): void {
    const { tool } = event;
    if (!tool) return;
    const entry = this.store.tool(bucket, tool.name);
    entry.n += 1;
    if (tool.outcome === "completed") entry.ok += 1;
    else if (tool.outcome === "failed") entry.failed += 1;
    else entry.refused += 1;
    entry.ms += tool.durationMs;
    entry.slowest = Math.max(entry.slowest, tool.durationMs);
    bucket.files += tool.files;
    bucket.lines += tool.lines;
  }

  private answered(bucket: Bucket, event: PluginObserverInput, id: string, at: number): void {
    const { approvals } = bucket;
    if (event.outcome === "completed") approvals.allowed += 1;
    else approvals.denied += 1;
    const asked = this.asking.get(id);
    if (asked === undefined) return;
    this.asking.delete(id);
    approvals.waitMs += Math.max(0, at - asked);
    approvals.waited += 1;
    approvals.longest = Math.max(approvals.longest, at - asked);
  }
}
