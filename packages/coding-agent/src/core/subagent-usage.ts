/**
 * sypi-core/subagents/usage — child token-usage accounting → parent session.
 *
 * Subagent children run under `sypi --mode json`, so their stdout is a stream of
 * session events (one JSON object per line). Each assistant `message_end`
 * carries a per-message sypi-ai `Usage`. Those are parsed here, aggregated into a
 * rolling window of output-token deltas across ALL live children, and surfaced
 * as two session-entry shapes so the statusline can render combined tok/s plus
 * per-agent totals. Session entries are the ONLY channel back to the parent.
 * Both the clock and the append sink are injected, so the window and the
 * heartbeat rate-limit are deterministic under test.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import type {
  SubagentChildUsage,
  SubagentUsageAccount,
  SubagentUsageReporter,
} from "./subagent-facade.ts";

/** Session-entry type: the live rolling heartbeat, plus a final completion flush. */
export const SUBAGENT_USAGE_ENTRY = "sypi.subagents.usage";
/** Session-entry type: one per child completion, carrying full usage totals. */
export const SUBAGENT_COMPLETION_ENTRY = "sypi.subagents.complete";

const UsageEventSchema = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    provider: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    usage: Type.Object({
      input: Type.Number(),
      output: Type.Number(),
      cacheRead: Type.Number(),
      cacheWrite: Type.Number(),
      cost: Type.Optional(
        Type.Object({
          total: Type.Number(),
        }),
      ),
    }),
  }),
});

const NestedCompletionEventSchema = Type.Object({
  type: Type.Literal("entry_appended"),
  entry: Type.Object({
    type: Type.Literal("custom"),
    customType: Type.Literal(SUBAGENT_COMPLETION_ENTRY),
    data: Type.Object({
      costUsd: Type.Number(),
    }),
  }),
});

/**
 * Parse one JSON-mode stdout line into assistant usage or a nested subagent's
 * completed cost. Returns `undefined` for unrelated or malformed events.
 * External input → Typebox-gated, never trusted raw.
 */
export function parseUsageLine(line: string): SubagentChildUsage | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (Check(UsageEventSchema, parsed)) {
    const { usage } = parsed.message;
    const costUsd = usage.cost?.total;
    return {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      ...(parsed.message.provider !== undefined ? { provider: parsed.message.provider } : {}),
      ...(parsed.message.model !== undefined ? { model: parsed.message.model } : {}),
      ...(costUsd !== undefined && costUsd >= 0 ? { costUsd } : {}),
    };
  }
  if (!Check(NestedCompletionEventSchema, parsed) || parsed.entry.data.costUsd < 0) {
    return undefined;
  }
  // Propagate descendant cost once without turning a completion into a TPS spike.
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: parsed.entry.data.costUsd,
  };
}

export interface SubagentUsageHeartbeat {
  readonly active: number;
  readonly outputTokens: number;
  readonly tokensLast10s: number;
  /** Cost accumulated by children that have not completed yet. */
  readonly activeCostUsd: number;
  readonly at: number;
}

export interface SubagentCompletionEntry {
  readonly agent: string;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly costUsd: number;
  readonly durationMs: number;
}

export interface SubagentUsageAccountantOptions {
  readonly appendEntry: (type: string, data: unknown) => void;
  readonly now: () => number;
  readonly windowMs?: number;
  readonly heartbeatMs?: number;
  readonly isOAuth?: (provider: string, modelId: string) => boolean;
}

interface WindowSample {
  readonly at: number;
  readonly output: number;
}

const DEFAULT_WINDOW_MS = 10_000;
const DEFAULT_HEARTBEAT_MS = 2_000;

/** Package-owned shared child-usage aggregation and bounded heartbeat stream. */
export class SubagentUsageAccountant implements SubagentUsageReporter {
  private readonly options: SubagentUsageAccountantOptions;
  private readonly samples: WindowSample[] = [];
  private readonly windowMs: number;
  private readonly heartbeatMs: number;
  private active = 0;
  private cumulativeOutput = 0;
  private activeCostUsd = 0;
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;

  constructor(options: SubagentUsageAccountantOptions) {
    this.options = options;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  }

  begin(agent: string, model: string): SubagentUsageAccount {
    this.active += 1;
    const startedAt = this.options.now();
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    let ended = false;
    return {
      observe: (usage): void => {
        total.input += usage.input;
        total.output += usage.output;
        total.cacheRead += usage.cacheRead;
        total.cacheWrite += usage.cacheWrite;
        const isOAuth =
          usage.provider !== undefined &&
          usage.model !== undefined &&
          this.options.isOAuth?.(usage.provider, usage.model) === true;
        if (
          usage.costUsd !== undefined &&
          Number.isFinite(usage.costUsd) &&
          usage.costUsd >= 0 &&
          !isOAuth
        ) {
          total.costUsd += usage.costUsd;
          this.activeCostUsd += usage.costUsd;
        }
        this.record(usage.output);
      },
      end: (): void => {
        if (ended) return;
        ended = true;
        this.active = Math.max(0, this.active - 1);
        this.activeCostUsd = Math.max(0, this.activeCostUsd - total.costUsd);
        const at = this.options.now();
        this.options.appendEntry(SUBAGENT_COMPLETION_ENTRY, {
          agent,
          model,
          ...total,
          durationMs: Math.max(0, at - startedAt),
        } satisfies SubagentCompletionEntry);
        this.emitHeartbeat(at, true);
      },
    };
  }

  private record(output: number): void {
    const at = this.options.now();
    if (output > 0) {
      this.cumulativeOutput += output;
      this.samples.push({ at, output });
    }
    this.emitHeartbeat(at, false);
  }

  private emitHeartbeat(at: number, force: boolean): void {
    this.prune(at);
    if (!force && at - this.lastHeartbeatAt < this.heartbeatMs) return;
    this.lastHeartbeatAt = at;
    this.options.appendEntry(SUBAGENT_USAGE_ENTRY, {
      active: this.active,
      outputTokens: this.cumulativeOutput,
      tokensLast10s: this.windowSum(),
      activeCostUsd: this.activeCostUsd,
      at,
    } satisfies SubagentUsageHeartbeat);
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while ((this.samples[0]?.at ?? Number.POSITIVE_INFINITY) < cutoff) this.samples.shift();
  }

  private windowSum(): number {
    return this.samples.reduce((sum, sample) => sum + sample.output, 0);
  }
}
