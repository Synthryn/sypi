/**
 * Reconciles estimates with provider-reported usage.
 *
 * Provider usage arrives after injection, so it cannot gate that decision. Each
 * turn supplies exact feedback. `ratio` corrects systematic bias, and
 * `observedBound` records the largest relative error. A bound that exceeds the
 * published family bound is reported as invalid for the workload.
 */
import { TOKEN_ERROR_BOUND } from "@synthryn/sypi-ai";
/** Cap on retained samples — this is a running diagnostic, not a log. */
const MAX_SAMPLES = 200;
/** Below this, a ratio is noise; the correction stays at 1. */
const MIN_SAMPLES_FOR_RATIO = 5;
/**
 * In-memory, per-family reconciliation. Nothing is persisted: a drift
 * measurement is only meaningful against the prompt shape that produced it, and
 * that shape does not survive a session.
 */
export class EstimatorDrift {
  samples = new Map();
  record(sample) {
    if (sample.estimated <= 0 || sample.reported <= 0) return;
    const bucket = this.samples.get(sample.family) ?? [];
    bucket.push(sample);
    if (bucket.length > MAX_SAMPLES) bucket.shift();
    this.samples.set(sample.family, bucket);
  }
  /**
   * Correction factor for a family's estimates. Returns 1 until enough samples
   * have accumulated for the ratio to mean anything.
   */
  correction(family) {
    const bucket = this.samples.get(family);
    if (bucket === undefined || bucket.length < MIN_SAMPLES_FOR_RATIO) return 1;
    let estimated = 0;
    let reported = 0;
    for (const sample of bucket) {
      estimated += sample.estimated;
      reported += sample.reported;
    }
    return estimated === 0 ? 1 : reported / estimated;
  }
  report(family) {
    const bucket = this.samples.get(family);
    if (bucket === undefined || bucket.length === 0) return undefined;
    let estimated = 0;
    let reported = 0;
    let worst = 0;
    for (const sample of bucket) {
      estimated += sample.estimated;
      reported += sample.reported;
      const error = Math.abs(sample.estimated - sample.reported) / sample.reported;
      if (error > worst) worst = error;
    }
    const publishedBound = TOKEN_ERROR_BOUND[family];
    return {
      family,
      samples: bucket.length,
      ratio: estimated === 0 ? 1 : reported / estimated,
      observedBound: worst,
      publishedBound,
      boundBreached: worst > publishedBound,
    };
  }
  reset() {
    this.samples.clear();
  }
}
/** One-line receipt for a family's drift, or undefined when nothing is measured. */
export function formatDrift(report) {
  if (report === undefined) return undefined;
  const bias = ((report.ratio - 1) * 100).toFixed(1);
  const worst = (report.observedBound * 100).toFixed(1);
  const published = (report.publishedBound * 100).toFixed(0);
  const verdict = report.boundBreached ? "over the stated bound" : "within the stated bound";
  return `tokens: ${report.family} estimate runs ${bias}% off over ${report.samples} turns, worst ${worst}% vs ${published}% - ${verdict}`;
}
