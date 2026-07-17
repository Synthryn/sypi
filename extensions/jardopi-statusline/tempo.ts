/**
 * jardopi-statusline — TPS + TTFT tempo ledger (T-192).
 *
 * A timing state machine over turn_start / message_start / message_update /
 * message_end, driven entirely by injected `performance.now()` timestamps (no
 * host clock here, so tests never sleep). It records time-to-first-token (TTFT,
 * at the first update) and a three-branch TPS gate:
 *   - primary  (≥5 updates, avg inter-chunk gap ≥1ms, stall-free): pure gen speed;
 *   - fallback (≥2 updates, ≥200ms window): full-window rate (under-estimates);
 *   - else `—`.
 * A per-model cap map plus MAX_PLAUSIBLE_TPS nulls out implausible rates; a
 * tool-call turn is clamped to the cap but never used to set/raise a learned
 * cap. If the host buffers updates into one lump instead of streaming, the
 * update count never reaches the fallback minimum and the ledger degrades to `—`.
 *
 * Single consumer (statusline) → kept local to the extension, not core.
 */

/** The `—` sentinel a caller renders when no plausible rate is available. */
export const TPS_NONE = "—" as const;

/** A gap longer than this between two updates counts as a stall (breaks "primary"). */
export const STALL_MS = 2_000;
/** No model streams faster than this to a client; a computed rate above it is a glitch → null. */
export const MAX_PLAUSIBLE_TPS = 2_000;
/** Primary branch needs at least this many updates. */
export const PRIMARY_MIN_UPDATES = 5;
/** Fallback branch needs at least this many updates. */
export const FALLBACK_MIN_UPDATES = 2;
/** Fallback branch needs at least this much elapsed streaming. */
export const FALLBACK_MIN_MS = 200;

/**
 * Per-model-family plausible-max tok/s. A computed rate above a model's cap is
 * clamped down to it (never nulled — a real fast burst just pins the bar). An
 * unknown family has no static cap (only MAX_PLAUSIBLE_TPS guards it), so the
 * learned cache can supply one.
 */
const MODEL_TPS_CAPS: Array<{ pattern: RegExp; cap: number }> = [
  { pattern: /claude|anthropic/i, cap: 400 },
  { pattern: /gpt|o[134]|codex|openai/i, cap: 400 },
  { pattern: /grok|xai/i, cap: 400 },
  { pattern: /deepseek|kimi|minimax|qwen/i, cap: 300 },
];

/** Static per-model-family cap, or undefined for an unknown family. */
export function modelTpsCap(modelId: string): number | undefined {
  return MODEL_TPS_CAPS.find((entry) => entry.pattern.test(modelId))?.cap;
}

/** One update sample: monotonic produced-token count observed at `at` (ms). */
interface Sample {
  at: number;
  produced: number;
}

/** The three-branch gate result over a sample series. */
export interface TpsGate {
  /** tok/s, or undefined when neither branch qualifies (renders as `—`). */
  tps?: number;
  /** Which branch produced the rate. */
  branch: "primary" | "fallback" | "none";
}

/**
 * Pure three-branch gate over the produced-token samples of a turn. Exported so
 * the branch logic is unit-tested directly from synthetic streams.
 */
export function gateTps(samples: readonly Sample[], stalls: number): TpsGate {
  const n = samples.length;
  const first = samples[0];
  const last = samples[n - 1];
  if (first === undefined || last === undefined || first === last) return { branch: "none" };
  const windowMs = last.at - first.at;
  const producedDelta = last.produced - first.produced;
  if (windowMs <= 0 || producedDelta <= 0) return { branch: "none" };
  const avgGap = windowMs / (n - 1);
  const rate = producedDelta / (windowMs / 1000);
  if (n >= PRIMARY_MIN_UPDATES && avgGap >= 1 && stalls === 0) {
    return { tps: rate, branch: "primary" };
  }
  if (n >= FALLBACK_MIN_UPDATES && windowMs >= FALLBACK_MIN_MS) {
    return { tps: rate, branch: "fallback" };
  }
  return { branch: "none" };
}

/**
 * Apply the sanity cap: a rate over MAX_PLAUSIBLE_TPS is a glitch → undefined; a
 * rate over the model cap is clamped to it. A tool-call turn is still clamped
 * but must not be used to learn a cap (that decision lives with the caller —
 * see {@link TempoLedger.tps} return `learnable`).
 */
export function sanitizeTps(rate: number, cap: number | undefined): number | undefined {
  if (rate > MAX_PLAUSIBLE_TPS) return undefined;
  if (cap !== undefined && rate > cap) return cap;
  return rate;
}

/** Result of reading the ledger's current rate. */
export interface TempoReading {
  /** Sanitized tok/s, or undefined → render as {@link TPS_NONE}. */
  tps?: number;
  /** TTFT in ms (first update since turn/message start), or undefined. */
  ttftMs?: number;
  /** True when this rate came from a stall-free non-tool turn (safe to learn a cap from). */
  learnable: boolean;
}

/**
 * The timing state machine. Feed it the four stream events with injected
 * timestamps; read `tps(modelId, capFor)` for the gated + sanitized rate and
 * `ttftMs()` for time-to-first-token.
 */
export class TempoLedger {
  private turnStartAt: number | undefined;
  private msgStartAt: number | undefined;
  private firstUpdateAt: number | undefined;
  private lastUpdateAt: number | undefined;
  private lastCumulative = 0;
  private base = 0;
  private stalls = 0;
  private toolCall = false;
  private samples: Sample[] = [];

  /** A new turn: clear all per-turn timing. */
  turnStart(at: number): void {
    this.turnStartAt = at;
    this.msgStartAt = undefined;
    this.firstUpdateAt = undefined;
    this.lastUpdateAt = undefined;
    this.lastCumulative = 0;
    this.base = 0;
    this.stalls = 0;
    this.toolCall = false;
    this.samples = [];
  }

  /** A new assistant message: reset the stall clock so the inter-message gap isn't a stall. */
  messageStart(at: number): void {
    this.msgStartAt = at;
    // Fold the finished message's tokens into the running base, then anchor the
    // stall clock at this boundary (the next update's gap is measured from here).
    this.base += this.lastCumulative;
    this.lastCumulative = 0;
    this.lastUpdateAt = at;
  }

  /** A streaming update carrying the message's cumulative output-token count. */
  messageUpdate(cumulativeOutput: number, at: number): void {
    if (this.firstUpdateAt === undefined) this.firstUpdateAt = at;
    if (this.lastUpdateAt !== undefined && at - this.lastUpdateAt > STALL_MS) this.stalls += 1;
    // A cumulative drop means a fresh message began without a message_start —
    // fold what we had into the base so `produced` stays monotonic.
    if (cumulativeOutput < this.lastCumulative) {
      this.base += this.lastCumulative;
    }
    this.lastCumulative = cumulativeOutput;
    this.samples.push({ at, produced: this.base + cumulativeOutput });
    this.lastUpdateAt = at;
  }

  /** A message ended; fold its tokens into the base. */
  messageEnd(_at: number): void {
    this.base += this.lastCumulative;
    this.lastCumulative = 0;
  }

  /** Mark this turn as containing a tool call (its rate is clamped, never learned from). */
  markToolCall(): void {
    this.toolCall = true;
  }

  /** TTFT: first-update time minus the turn (or message) start, or undefined. */
  ttftMs(): number | undefined {
    const anchor = this.turnStartAt ?? this.msgStartAt;
    if (anchor === undefined || this.firstUpdateAt === undefined) return undefined;
    const ttft = this.firstUpdateAt - anchor;
    return ttft >= 0 ? ttft : undefined;
  }

  /**
   * The current gated + sanitized reading. `capFor` supplies the per-model cap
   * (static map ∪ learned cache); a stall-free non-tool primary/fallback rate is
   * flagged `learnable` so the caller may raise the learned cap from it.
   */
  tps(modelId: string, capFor: (id: string) => number | undefined): TempoReading {
    const gate = gateTps(this.samples, this.stalls);
    const reading: TempoReading = { learnable: false };
    const ttft = this.ttftMs();
    if (ttft !== undefined) reading.ttftMs = ttft;
    if (gate.tps === undefined) return reading;
    const sane = sanitizeTps(gate.tps, capFor(modelId));
    if (sane === undefined) return reading;
    reading.tps = sane;
    reading.learnable = !this.toolCall && this.stalls === 0;
    return reading;
  }
}
