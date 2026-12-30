import { BYTES_PER_TOKEN } from "../../../../../packages/runtime/src/context/estimate.ts";

export interface RateMeterOptions {
  readonly now: () => number;
  /** Samples older than this stop counting towards the figure. */
  readonly windowMs?: number;
  /** A silence longer than this is not streaming time: it is cut out and hides the figure. */
  readonly gapMs?: number;
  /** Streaming time needed before any figure shows. */
  readonly minFlowMs?: number;
  /** UTF-8 bytes of text needed before any figure shows. */
  readonly minBytes?: number;
}

interface Sample {
  readonly at: number;
  /** Bytes that arrived over `flowMs`; 0 for the first chunk after a start or a gap. */
  readonly bytes: number;
  readonly flowMs: number;
}

/**
 * Tokens a second of a streaming answer, estimated from its text. The first chunk after a start or
 * a silence only anchors the clock: its bytes have no known duration, so they are not counted.
 */
export function createRateMeter(options: RateMeterOptions) {
  const { now, windowMs = 3000, gapMs = 2500, minFlowMs = 1000, minBytes = 72 } = options;
  let samples: Sample[] = [];
  let totalBytes = 0;
  let totalFlowMs = 0;
  let shown: number | undefined;

  const rate = (): number | undefined => {
    const at = now();
    const latest = samples.at(-1);
    if (latest === undefined || at - latest.at > gapMs) return undefined;
    if (totalFlowMs < minFlowMs || totalBytes < minBytes) return undefined;
    let bytes = 0;
    let flowMs = 0;
    for (const sample of samples) {
      if (sample.at <= at - windowMs) continue;
      bytes += sample.bytes;
      flowMs += sample.flowMs;
    }
    return flowMs === 0 ? undefined : Math.round(bytes / BYTES_PER_TOKEN / (flowMs / 1000));
  };

  return {
    /** Records `bytes` of new text arriving now. */
    feed(bytes: number): void {
      const at = now();
      const previous = samples.at(-1);
      const gap = previous === undefined ? undefined : at - previous.at;
      const flowing = gap !== undefined && gap <= gapMs;
      const sample = flowing ? { at, bytes, flowMs: gap } : { at, bytes: 0, flowMs: 0 };
      samples.push(sample);
      totalBytes += sample.bytes;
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
      totalBytes = 0;
      totalFlowMs = 0;
      shown = undefined;
    },
  };
}
