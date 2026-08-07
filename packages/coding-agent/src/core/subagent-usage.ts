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

/** Session-entry type: the live rolling heartbeat (rate-limited to <=1 / 2s). */
export const SUBAGENT_USAGE_ENTRY = "sypi.subagents.usage";
/** Session-entry type: one per child completion, carrying full token totals. */
export const SUBAGENT_COMPLETION_ENTRY = "sypi.subagents.complete";

const UsageEventSchema = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    usage: Type.Object({
      input: Type.Number(),
      output: Type.Number(),
      cacheRead: Type.Number(),
      cacheWrite: Type.Number(),
    }),
  }),
});

/**
 * Parse one JSON-mode stdout line into that assistant message's usage, or
 * `undefined` for the session header, non-assistant events, and malformed
 * lines. External input → Typebox-gated, never trusted raw.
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
  if (!Check(UsageEventSchema, parsed)) return undefined;
  const { usage } = parsed.message;
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
  };
}

export interface SubagentUsageHeartbeat {
  readonly active: number;
  readonly outputTokens: number;
  readonly tokensLast10s: number;
  readonly at: number;
}

export interface SubagentCompletionEntry {
  readonly agent: string;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly durationMs: number;
}

export interface SubagentUsageAccountantOptions {
  readonly appendEntry: (type: string, data: unknown) => void;
  readonly now: () => number;
  readonly windowMs?: number;
  readonly heartbeatMs?: number;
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
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;

  constructor(options: SubagentUsageAccountantOptions) {
    this.options = options;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  }

  begin(agent: string, model: string): SubagentUsageAccount {
    this.active += 1;
    const startedAt = this.options.now();
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let ended = false;
    return {
      observe: (usage): void => {
        total.input += usage.input;
        total.output += usage.output;
        total.cacheRead += usage.cacheRead;
        total.cacheWrite += usage.cacheWrite;
        this.record(usage.output);
      },
      end: (): void => {
        if (ended) return;
        ended = true;
        this.active = Math.max(0, this.active - 1);
        this.options.appendEntry(SUBAGENT_COMPLETION_ENTRY, {
          agent,
          model,
          ...total,
          durationMs: Math.max(0, this.options.now() - startedAt),
        } satisfies SubagentCompletionEntry);
      },
    };
  }

  private record(output: number): void {
    const at = this.options.now();
    if (output > 0) {
      this.cumulativeOutput += output;
      this.samples.push({ at, output });
    }
    this.prune(at);
    if (at - this.lastHeartbeatAt < this.heartbeatMs) return;
    this.lastHeartbeatAt = at;
    this.options.appendEntry(SUBAGENT_USAGE_ENTRY, {
      active: this.active,
      outputTokens: this.cumulativeOutput,
      tokensLast10s: this.windowSum(),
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
