import type { SubagentUsageAccount, SubagentUsageReporter } from "./subagent-facade.ts";

export const SUBAGENT_USAGE_ENTRY = "sypi.subagents.usage";
export const SUBAGENT_COMPLETION_ENTRY = "sypi.subagents.complete";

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
