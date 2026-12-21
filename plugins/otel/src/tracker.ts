import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import type { Configuration } from "./config.ts";
import type { Metrics } from "./metrics.ts";
import { dbl, spanId, traceId, type Attrs, type Span } from "./otlp.ts";

/** Spans one run keeps; a longer run counts the rest in `sypi.run.dropped_spans`. */
const RUN_SPANS = 400;
/** Runs, calls and answers waiting for their other half; bounded so a lost event cannot grow them. */
const PENDING = 128;

interface Run {
  readonly traceId: string;
  readonly rootId: string;
  readonly sessionId: string;
  readonly startMs: number;
  readonly sampled: boolean;
  readonly spans: Span[];
  dropped: number;
  requests: number;
  tools: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
}

const remember = <T>(map: Map<string, T>, key: string, value: T) => {
  map.set(key, value);
  if (map.size > PENDING) map.delete(map.keys().next().value as string);
};

/** A name that is safe to export as an attribute: the kind of a tool or a model id, never free text. */
const clean = (name: string) => name.replaceAll(/[^A-Za-z0-9._:/-]/gu, "_").slice(0, 64);

/** Where a finished trace goes and what the exporter should count. */
interface Sink {
  /** The spans of a settled run; none when the run was not sampled. */
  finished(spans: Span[]): void;
}

/** Turns the host's observer events into one trace per run; times are the moments the events arrive. */
export class Tracker {
  private readonly runs = new Map<string, Run>();
  private readonly requested = new Map<string, number>();
  private readonly asking = new Map<string, number>();
  /** Runs that settled: a parent's `child.finished` links to the child's trace. */
  private readonly settled = new Map<string, { traceId: string; spanId: string }>();

  constructor(
    private readonly metrics: Metrics,
    private readonly sink: Sink,
    private readonly now: () => number = Date.now,
  ) {}

  /** Drops the runs in flight (the collector was disconnected or the plugin turned off). */
  reset(): void {
    this.runs.clear();
  }

  private run(key: string, sessionId: string, at: number, config: Configuration): Run {
    const known = this.runs.get(key);
    if (known) return known;
    const id = traceId();
    const run: Run = {
      traceId: id,
      rootId: spanId(),
      sessionId,
      startMs: at,
      sampled: Number.parseInt(id.slice(0, 8), 16) % 100 < config.samplingPercent,
      spans: [],
      dropped: 0,
      requests: 0,
      tools: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
    };
    remember(this.runs, key, run);
    return run;
  }

  private add(run: Run, span: Omit<Span, "traceId" | "spanId" | "parentSpanId">): void {
    if (!run.sampled) return;
    if (run.spans.length >= RUN_SPANS) run.dropped += 1;
    else
      run.spans.push({ ...span, traceId: run.traceId, spanId: spanId(), parentSpanId: run.rootId });
  }

  record(event: PluginObserverInput, config: Configuration): void {
    if (event.context.kind !== "operation") return;
    const { scope } = event.context;
    const key = `${scope.sessionId}/${scope.runId}`;
    const at = this.now();
    const related = event.relatedId ?? event.eventId;
    if (event.phase === "run.settled") return this.settle(key, event, at, config);
    const run = this.run(key, scope.sessionId, at, config);
    switch (event.phase) {
      case "model.requested":
        remember(this.requested, related, at);
        break;
      case "model.completed":
        if (event.outcome === "failed" || event.outcome === "cancelled")
          this.failedRequest(run, event, related, at);
        break;
      case "model.usage":
        this.usage(run, event, related, at, config);
        break;
      case "tool.finished":
        this.tool(run, event, at, config);
        break;
      case "approval.waiting":
        remember(this.asking, related, at);
        break;
      case "approval.resolved": {
        const asked = this.asking.get(related) ?? at;
        this.asking.delete(related);
        const allowed = event.outcome === "completed";
        this.add(run, {
          name: "sypi.approval",
          kind: 1,
          startMs: asked,
          endMs: at,
          attributes: {
            "sypi.approval.decision": allowed ? "allowed" : "denied",
            "sypi.approval.wait_ms": at - asked,
          },
        });
        break;
      }
      case "compaction.waiting":
        this.add(run, {
          name: "sypi.compaction",
          kind: 1,
          startMs: at,
          endMs: at,
          attributes: { "sypi.compaction.state": "waiting" },
        });
        break;
      case "child.finished":
      case "child.failed": {
        const failed = event.phase === "child.failed";
        const child = event.relatedId === null ? undefined : this.settled.get(event.relatedId);
        this.add(run, {
          name: "sypi.subagent",
          kind: 1,
          startMs: at,
          endMs: at,
          attributes: { "sypi.subagent.outcome": failed ? "failed" : "completed" },
          ...(child ? { links: [child] } : {}),
          ...(failed ? { error: true } : {}),
        });
        break;
      }
      default:
        break;
    }
  }

  private failedRequest(run: Run, event: PluginObserverInput, id: string, at: number): void {
    const began = this.requested.get(id);
    this.requested.delete(id);
    run.requests += 1;
    this.metrics.add("sypi.model.requests", { "sypi.outcome": event.outcome }, 1);
    this.add(run, {
      name: "sypi.model.request",
      kind: 3,
      startMs: began ?? at,
      endMs: at,
      attributes: {
        "sypi.outcome": event.outcome,
        "sypi.model.latency_ms": began === undefined ? undefined : at - began,
      },
      error: event.outcome === "failed",
    });
  }

  private usage(
    run: Run,
    event: PluginObserverInput,
    id: string,
    at: number,
    config: Configuration,
  ): void {
    const { usage } = event;
    if (!usage) return;
    const ended = usage.finishedAtMs ?? at;
    const began = this.requested.get(id);
    this.requested.delete(id);
    const start = began !== undefined && began <= ended ? began : ended;
    const model = config.includeModelNames ? clean(usage.modelId) : undefined;
    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;
    const read = usage.cachedInputTokens ?? 0;
    const write = usage.cacheWriteTokens ?? 0;
    run.requests += 1;
    run.inputTokens += input;
    run.outputTokens += output;
    run.cost += usage.costUsd ?? 0;
    const labels: Attrs = { "gen_ai.request.model": model };
    this.metrics.add("sypi.model.requests", { ...labels, "sypi.outcome": "completed" }, 1);
    for (const [type, count] of [
      ["input", input],
      ["output", output],
      ["cache_read", read],
      ["cache_write", write],
    ] as const)
      this.metrics.add("sypi.tokens", { ...labels, "sypi.token.type": type }, count);
    this.metrics.add("sypi.cost", labels, usage.costUsd ?? 0);
    this.add(run, {
      name: "sypi.model.request",
      kind: 3,
      startMs: start,
      endMs: ended,
      attributes: {
        "gen_ai.system": clean(usage.provider),
        "gen_ai.request.model": model,
        "gen_ai.usage.input_tokens": input,
        "gen_ai.usage.output_tokens": output,
        "sypi.usage.cache_read_tokens": read,
        "sypi.usage.cache_write_tokens": write,
        "sypi.cost.usd": usage.costUsd === null ? undefined : dbl(usage.costUsd),
        "sypi.model.latency_ms": ended - start,
        "sypi.outcome": "completed",
      },
    });
  }

  private tool(run: Run, event: PluginObserverInput, at: number, config: Configuration): void {
    const { tool } = event;
    if (!tool) return;
    const name = config.includeToolNames ? clean(tool.name) : undefined;
    run.tools += 1;
    this.metrics.add(
      "sypi.tool.calls",
      { "sypi.tool.name": name, "sypi.outcome": tool.outcome },
      1,
    );
    this.add(run, {
      name: name === undefined ? "sypi.tool" : `sypi.tool ${name}`,
      kind: 1,
      startMs: at - tool.durationMs,
      endMs: at,
      attributes: {
        "sypi.tool.name": name,
        "sypi.outcome": tool.outcome,
        "sypi.tool.duration_ms": tool.durationMs,
        "sypi.tool.files": tool.files,
        "sypi.tool.lines": tool.lines,
      },
      error: tool.outcome === "failed",
    });
  }

  private settle(key: string, event: PluginObserverInput, at: number, config: Configuration): void {
    if (event.context.kind !== "operation") return;
    const run = this.runs.get(key) ?? this.run(key, event.context.scope.sessionId, at, config);
    this.runs.delete(key);
    remember(this.settled, event.context.scope.runId, { traceId: run.traceId, spanId: run.rootId });
    if (!run.sampled) return this.sink.finished([]);
    const root: Span = {
      traceId: run.traceId,
      spanId: run.rootId,
      name: "sypi.run",
      kind: 1,
      startMs: run.startMs,
      endMs: at,
      attributes: {
        "sypi.session.id": run.sessionId,
        "sypi.run.outcome": event.outcome,
        "sypi.run.model_requests": run.requests,
        "sypi.run.tool_calls": run.tools,
        "gen_ai.usage.input_tokens": run.inputTokens,
        "gen_ai.usage.output_tokens": run.outputTokens,
        "sypi.cost.usd": dbl(run.cost),
        "sypi.run.dropped_spans": run.dropped > 0 ? run.dropped : undefined,
      },
      ...(event.outcome === "failed"
        ? { error: true }
        : event.outcome === "completed"
          ? { ok: true }
          : {}),
    };
    this.sink.finished([root, ...run.spans]);
  }
}
