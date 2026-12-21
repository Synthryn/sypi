import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import type { Configuration } from "./config.ts";
import { Exporter, type Post } from "./exporter.ts";
import { Metrics } from "./metrics.ts";
import { resourceOf, type Resource, type Span } from "./otlp.ts";
import { Tracker } from "./tracker.ts";

/** One profile's recording and export: its runs in flight, its queue and its counters. */
export class Pipeline {
  readonly metrics: Metrics;
  readonly exporter: Exporter;
  private readonly tracker: Tracker;
  private limit: number = 512;

  constructor(
    private readonly instance: string,
    private readonly now: () => number,
    warn: (message: string) => void,
  ) {
    this.metrics = new Metrics(now());
    this.exporter = new Exporter(now, warn);
    this.tracker = new Tracker(
      this.metrics,
      {
        finished: (spans: Span[]) => this.exporter.enqueue(spans, this.limit),
      },
      now,
    );
  }

  resource(config: Configuration): Resource {
    return resourceOf({
      ...config.resource,
      "service.name": config.serviceName,
      "service.instance.id": this.instance,
      "telemetry.sdk.name": "sypi-otel",
    });
  }

  /** Counts one event; a run that settled is exported (with whatever else is queued) before this returns. */
  async observe(event: PluginObserverInput, config: Configuration, post: Post): Promise<void> {
    if (event.context.kind !== "operation") return;
    if (!config.enabled || !config.destination) return this.tracker.reset();
    this.limit = config.queueSpans;
    const startedAt = this.now();
    this.tracker.record(event, config);
    if (event.phase === "run.settled")
      await this.exporter.flush(post, config, this.resource(config), this.metrics, startedAt);
  }
}
