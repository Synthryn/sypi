import {
  graphemeMetrics,
  incrementalGraphemeMetrics,
  isIndependentAscii,
  spliceIndependentMetrics,
  type GraphemeMetrics,
} from "./text-input-graphemes.ts";

/** Keeps grapheme boundaries and terminal-cell widths coherent across edits. */
export class TextInputMetricsCache {
  #value: string | undefined;
  #metrics: GraphemeMetrics | undefined;

  get(value: string): GraphemeMetrics {
    if (this.#value === value && this.#metrics !== undefined) return this.#metrics;
    const metrics = graphemeMetrics(value);
    this.set(value, metrics);
    return metrics;
  }

  set(value: string, metrics: GraphemeMetrics): void {
    this.#value = value;
    this.#metrics = metrics;
  }

  edit(
    previousValue: string,
    nextValue: string,
    start: number,
    end: number,
    inserted: string,
  ): GraphemeMetrics {
    const previous = this.get(previousValue);
    const next =
      isIndependentAscii(previousValue) && isIndependentAscii(inserted)
        ? spliceIndependentMetrics(previous, start, end, inserted.length)
        : incrementalGraphemeMetrics(previous, nextValue, start, end, inserted.length);
    this.set(nextValue, next);
    return next;
  }
}
