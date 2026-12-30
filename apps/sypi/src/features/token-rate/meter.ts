/** Streamed prose, counted in characters; request sizes are counted in bytes, at 3 per token. */
const CHARS_PER_TOKEN = 4;

export interface RateMeterOptions {
  readonly now: () => number;
  /** Samples older than this stop counting towards the figure. */
  readonly windowMs?: number;
  /** A silence longer than this is not streaming time: it is cut out and hides the figure. */
  readonly gapMs?: number;
  /** Streaming time needed before any figure shows. */
  readonly minFlowMs?: number;
  /** Characters needed before any figure shows. */
  readonly minChars?: number;
}

interface Sample {
  readonly at: number;
  /** Characters that arrived over `flowMs`; 0 for the first chunk after a start or a gap. */
  readonly chars: number;
  readonly flowMs: number;
}

/**
 * Tokens a second of a streaming answer, estimated from its text. The first chunk after a start or
 * a silence only anchors the clock: its characters have no known duration, so they are not counted.
 */
export function createRateMeter(options: RateMeterOptions) {
  const { now, windowMs = 3000, gapMs = 2500, minFlowMs = 1000, minChars = 96 } = options;
  let samples: Sample[] = [];
  let totalChars = 0;
  let totalFlowMs = 0;
  let shown: number | undefined;

  const rate = (): number | undefined => {
    const at = now();
    const latest = samples.at(-1);
    if (latest === undefined || at - latest.at > gapMs) return undefined;
    if (totalFlowMs < minFlowMs || totalChars < minChars) return undefined;
    let chars = 0;
    let flowMs = 0;
    for (const sample of samples) {
      if (sample.at <= at - windowMs) continue;
      chars += sample.chars;
      flowMs += sample.flowMs;
    }
    return flowMs === 0 ? undefined : Math.round(chars / CHARS_PER_TOKEN / (flowMs / 1000));
  };

  return {
    /** Records `chars` new characters arriving now. */
    feed(chars: number): void {
      const at = now();
      const previous = samples.at(-1);
      const gap = previous === undefined ? undefined : at - previous.at;
      const flowing = gap !== undefined && gap <= gapMs;
      const sample = flowing ? { at, chars, flowMs: gap } : { at, chars: 0, flowMs: 0 };
      samples.push(sample);
      totalChars += sample.chars;
      totalFlowMs += sample.flowMs;
      samples = samples.filter((entry) => entry.at > at - windowMs);
      shown = rate() ?? shown;
    },
    /** The live figure, or undefined before enough evidence and during a silence. */
    rate,
    /** The newest figure that was live, kept after the stream stops. */
    last: (): number | undefined => shown,
    reset(): void {
      samples = [];
      totalChars = 0;
      totalFlowMs = 0;
      shown = undefined;
    },
  };
}
