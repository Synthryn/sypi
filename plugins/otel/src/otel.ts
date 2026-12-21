import { randomUUID } from "node:crypto";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { SETUP } from "./config.ts";
import type { Host } from "./host.ts";
import { Pipeline } from "./pipeline.ts";

/** Profiles recorded at once; the oldest is forgotten past it. */
const PROFILES = 8;

/** The plugin's state: one pipeline per profile, so a run is never exported to another profile's collector. */
export class Otel {
  private readonly pipelines = new Map<string, Pipeline>();
  private readonly instance = randomUUID();

  constructor(
    private readonly host: Host,
    private readonly warn: (message: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  pipeline(profileId: string): Pipeline {
    const known = this.pipelines.get(profileId);
    if (known) return known;
    const made = new Pipeline(this.instance, this.now, this.warn);
    this.pipelines.set(profileId, made);
    if (this.pipelines.size > PROFILES)
      this.pipelines.delete(this.pipelines.keys().next().value as string);
    return made;
  }

  /** One observer event of an admitted operation. */
  async observe(event: PluginObserverInput, occurrenceId: string): Promise<void> {
    if (event.context.kind !== "operation") return;
    const { scope } = event.context;
    const config = await this.host.settings(occurrenceId, scope);
    await this.pipeline(scope.profileId).observe(event, config, (path, body) =>
      this.host.post(occurrenceId, config, path, body),
    );
  }

  /** The panel's Test connection: what the person reads afterwards. */
  async test(occurrenceId: string, scope: PluginHostScope): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.destination) return SETUP;
    const pipeline = this.pipeline(scope.profileId);
    return pipeline.exporter.test(
      (path, body) => this.host.post(occurrenceId, config, path, body),
      config,
      pipeline.resource(config),
    );
  }
}
