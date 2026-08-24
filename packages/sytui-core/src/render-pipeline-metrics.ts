import type {
  SceneRenderMetrics,
  SceneRenderMetricsOptions,
  SceneRenderStage,
} from "./render-pipeline.ts";

export interface RenderMetricsRecorder {
  readonly add: (stage: SceneRenderStage, elapsedMs: number) => void;
  readonly elapsed: (startedAt: number) => number;
  readonly finish: (startedAt: number) => SceneRenderMetrics | undefined;
  readonly start: () => number;
}

export function createRenderMetrics(
  options: SceneRenderMetricsOptions | undefined,
): RenderMetricsRecorder {
  if (options === undefined) return NOOP_RENDER_METRICS;
  const now = options.now ?? monotonicNow;
  let lastNow: number | undefined;
  const readNow = (): number => {
    const reading = now();
    if (!Number.isFinite(reading)) {
      throw new Error("render metrics clock returned a non-finite value");
    }
    if (lastNow !== undefined && reading < lastNow) return lastNow;
    lastNow = reading;
    return reading;
  };
  const stages: Record<SceneRenderStage, number> = {
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
  return {
    add: (stage, elapsedMs): void => {
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
        throw new Error("render metrics produced an invalid stage duration");
      }
      stages[stage] = Math.min(Number.MAX_VALUE, stages[stage] + elapsedMs);
    },
    elapsed: (startedAt): number => {
      const elapsed = readNow() - startedAt;
      if (!Number.isFinite(elapsed)) return Number.MAX_VALUE;
      return Math.max(0, elapsed);
    },
    finish: (startedAt): SceneRenderMetrics => {
      const elapsed = readNow() - startedAt;
      const totalMs = Number.isFinite(elapsed) ? Math.max(0, elapsed) : Number.MAX_VALUE;
      return Object.freeze({
        stages: Object.freeze({ ...stages }),
        totalMs,
      });
    },
    start: (): number => readNow(),
  };
}

function monotonicNow(): number {
  return performance.now();
}

export const NOOP_RENDER_METRICS: RenderMetricsRecorder = Object.freeze({
  add: (): void => {},
  elapsed: (): number => 0,
  finish: (): undefined => undefined,
  start: (): number => 0,
});
