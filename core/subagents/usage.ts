/**
 * sypi-core/subagents/usage — child token-usage accounting → parent session.
 *
 * Subagent children run under `sypi --mode json`, so their stdout is a stream of
 * session events (one JSON object per line). Each assistant `message_end`
 * carries a per-message pi-ai `Usage` (types.d.ts:248). We parse those, keep a
 * rolling ~10s window of output-token deltas aggregated across ALL live
 * children, and surface two session-entry shapes so the statusline can
 * render combined tok/s + per-agent totals. Session entries are the ONLY channel
 * back to the parent — nothing is imported from another extension. Both the
 * clock and the append sink are injected, so the window + heartbeat rate-limit
 * are deterministic under test.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";

/** The token fields we track from a child assistant message (pi-ai `Usage`). */
export interface ChildUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Session-entry type: the live rolling heartbeat (rate-limited to <=1 / 2s). */
export const USAGE_ENTRY = "sypi.subagents.usage";
/** Session-entry type: one per child completion, carrying full token totals. */
export const COMPLETION_ENTRY = "sypi.subagents.complete";

/** Live heartbeat shape appended under {@link USAGE_ENTRY}. */
export interface UsageHeartbeat {
  /** Children currently streaming. */
  active: number;
  /** Cumulative output tokens across every child this session. */
  outputTokens: number;
  /** Output tokens produced in the trailing window (~10s): tok/s = value / 10. */
  tokensLast10s: number;
  /** Clock ms when this heartbeat was emitted. */
  at: number;
}

/** Completion shape appended under {@link COMPLETION_ENTRY}. */
export interface CompletionEntry {
  agent: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  durationMs: number;
}

/** A per-child sink: fed each message's usage, then ended exactly once on exit. */
export interface ChildAccount {
  observe: (usage: ChildUsage) => void;
  end: () => void;
}

/** What a child launcher needs from the accountant: open a per-child account. */
export interface UsageReporter {
  begin: (agent: string, model: string) => ChildAccount;
}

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
export function parseUsageLine(line: string): ChildUsage | undefined {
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

export interface AccountantDeps {
  appendEntry: (type: string, data: unknown) => void;
  now: () => number;
  /** Rolling window span in ms; default 10_000. */
  windowMs?: number;
  /** Minimum ms between heartbeats; default 2_000. */
  heartbeatMs?: number;
}

interface WindowSample {
  at: number;
  output: number;
}

const DEFAULT_WINDOW_MS = 10_000;
const DEFAULT_HEARTBEAT_MS = 2_000;

/**
 * One accountant per extension load, shared across every spawned child, so the
 * rolling window and active-count aggregate concurrent agents. Heartbeats are
 * emitted only while children stream (on each observed message) and never more
 * than once per {@link AccountantDeps.heartbeatMs}.
 */
export class UsageAccountant implements UsageReporter {
  private readonly deps: AccountantDeps;
  private readonly window: WindowSample[] = [];
  private active = 0;
  private cumulativeOutput = 0;
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;
  private readonly windowMs: number;
  private readonly heartbeatMs: number;

  constructor(deps: AccountantDeps) {
    this.deps = deps;
    this.windowMs = deps.windowMs ?? DEFAULT_WINDOW_MS;
    this.heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  }

  begin(agent: string, model: string): ChildAccount {
    this.active += 1;
    const startedAt = this.deps.now();
    const total: ChildUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let ended = false;
    return {
      observe: (usage: ChildUsage): void => {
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
        const entry: CompletionEntry = {
          agent,
          model,
          input: total.input,
          output: total.output,
          cacheRead: total.cacheRead,
          cacheWrite: total.cacheWrite,
          durationMs: Math.max(0, this.deps.now() - startedAt),
        };
        this.deps.appendEntry(COMPLETION_ENTRY, entry);
      },
    };
  }

  private record(outputDelta: number): void {
    const at = this.deps.now();
    if (outputDelta > 0) {
      this.cumulativeOutput += outputDelta;
      this.window.push({ at, output: outputDelta });
    }
    this.prune(at);
    if (at - this.lastHeartbeatAt < this.heartbeatMs) return;
    this.lastHeartbeatAt = at;
    const entry: UsageHeartbeat = {
      active: this.active,
      outputTokens: this.cumulativeOutput,
      tokensLast10s: this.windowSum(),
      at,
    };
    this.deps.appendEntry(USAGE_ENTRY, entry);
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.window.length > 0 && (this.window[0]?.at ?? 0) < cutoff) {
      this.window.shift();
    }
  }

  private windowSum(): number {
    let sum = 0;
    for (const sample of this.window) sum += sample.output;
    return sum;
  }
}
