import type { Attrs, Series } from "./otlp.ts";

const INFO = {
  "sypi.tokens": { unit: "{token}", description: "Tokens by kind", double: false },
  "sypi.cost": { unit: "USD", description: "Cost the provider reported", double: true },
  "sypi.model.requests": { unit: "{request}", description: "Model requests", double: false },
  "sypi.tool.calls": { unit: "{call}", description: "Tool calls by outcome", double: false },
} as const;
export type MetricName = keyof typeof INFO;

/** Series held at once: a metrics export is one request of at most 16 KiB. */
const SERIES = 24;

/** Counters since the plugin started; each export carries their running totals (cumulative sums). */
export class Metrics {
  private readonly series = new Map<string, Series>();
  /** Increments of series that did not fit. */
  dropped = 0;
  constructor(readonly startMs: number) {}

  add(name: MetricName, attributes: Attrs, amount: number): void {
    if (amount <= 0) return;
    const key = `${name}${JSON.stringify(attributes)}`;
    const known = this.series.get(key);
    if (known) this.series.set(key, { ...known, value: known.value + amount });
    else if (this.series.size >= SERIES) this.dropped += 1;
    else this.series.set(key, { name, ...INFO[name], attributes, value: amount });
  }

  get size(): number {
    return this.series.size;
  }

  snapshot(): Series[] {
    return [...this.series.values()];
  }
}
