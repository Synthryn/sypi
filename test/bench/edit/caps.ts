/**
 * Per-case bounds on a model candidate.
 *
 * A looping model has no natural end. The first live run gave a case no bound
 * at all and lost five of fourteen to an outer kill, and a killed case reports
 * nothing at all - its cell is blank rather than wrong. Two bounds replace that
 * kill: tool calls spent and wall time elapsed. A case that reaches either is
 * stopped and scored on the tree it left, carrying the cap it hit, so the
 * matrix keeps a result instead of losing a cell.
 *
 * The call cap stops the session and lets it unwind; the wall-time cap is the
 * backstop that resolves the case whether or not the session unwinds at all.
 */

/** Which bound ended a case. */
export type Exhaustion = "calls" | "time";

export interface CaseCaps {
  /** Tool calls one case may spend before its session is stopped. */
  readonly maxCalls: number;
  /** Wall time one case may spend before its session is stopped. */
  readonly maxMs: number;
}

/**
 * The timer seam. The bench arms a real timer; a test drives the wall-time cap
 * by firing this by hand, so no assertion waits on a clock.
 */
export interface CapClock {
  /** Arm `fire` for `ms` from now. The returned function disarms it. */
  after(ms: number, fire: () => void): () => void;
}

export const realClock: CapClock = {
  after(ms, fire) {
    // Unreferenced: a cap still armed when a case finishes early must not hold
    // the process open until it fires.
    const handle = setTimeout(fire, ms);
    handle.unref();
    return () => {
      clearTimeout(handle);
    };
  },
};

export interface CapGuard {
  /** Count one tool call, stopping the session at the call cap. */
  recordCall(): void;
  /** Resolves when the wall-time cap fires, so a session that hangs still ends. */
  readonly deadline: Promise<void>;
  /** The cap that ended the case, or undefined if neither did. */
  reason(): Exhaustion | undefined;
  /** Disarm the wall-time cap. Call once, when the case is over. */
  release(): void;
}

/**
 * `stop` is asked to end the session at most once: whichever cap fires first
 * owns the reason, and calls still arriving from work already in flight are
 * counted but change nothing.
 */
export function guardCase(caps: CaseCaps, stop: () => void, clock: CapClock = realClock): CapGuard {
  let exhausted: Exhaustion | undefined;
  let calls = 0;
  let disarm: (() => void) | undefined;

  const deadline = new Promise<void>((resolve) => {
    disarm = clock.after(caps.maxMs, () => {
      exhausted ??= "time";
      stop();
      resolve();
    });
  });

  return {
    recordCall(): void {
      calls += 1;
      if (exhausted !== undefined || calls < caps.maxCalls) return;
      exhausted = "calls";
      stop();
    },
    deadline,
    reason(): Exhaustion | undefined {
      return exhausted;
    },
    release(): void {
      disarm?.();
    },
  };
}

/** How a cap reads in a report, with the bound it was set to. */
export function describeExhaustion(reason: Exhaustion, caps: CaseCaps): string {
  return reason === "calls"
    ? `spent its ${caps.maxCalls}-call budget`
    : `ran past its ${Math.round(caps.maxMs / 1000)}s budget`;
}
