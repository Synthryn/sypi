import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { JobFeed, type Notify } from "./host-jobs.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What the plugin asks the host for: admitted effects and the package settings. */
export class Host {
  private readonly cache = new Map<string, Configuration>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
  ) {}

  async effect(occurrenceId: string, effect: PluginHostEffectSpec): Promise<unknown> {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  /** Puts a stoppable job in the host's Jobs tray; a host that refuses leaves the work as it was. */
  async job(
    occurrenceId: string,
    jobId: string,
    title: string,
    notify: Notify,
  ): Promise<JobFeed | undefined> {
    try {
      await this.effect(occurrenceId, {
        kind: "job.register",
        jobId,
        title: title.slice(0, 128),
        stoppable: true,
      });
      return new JobFeed(jobId, notify);
    } catch {
      return undefined;
    }
  }

  /** Tool names of the packages installed in the profile (not core tools), read fresh: they change without the settings. */
  async installedTools(occurrenceId: string): Promise<readonly string[]> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      includeInstalledTools: true,
    });
    return read.installedTools ?? [];
  }

  /** The package settings admitted for the occurrence, read once per configuration revision. */
  async settings(
    occurrenceId: string,
    scope: Pick<PluginHostScope, "profileId" | "configRevision">,
  ): Promise<Configuration> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    const known = this.cache.get(key);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, config);
    return config;
  }
}
