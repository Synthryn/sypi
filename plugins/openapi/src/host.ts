import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import type { Fetch } from "./library.ts";
import { Refusal } from "./spec.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What the plugin asks the host for: admitted effects, the package settings and the installed tools. */
export class Host {
  private readonly cache = new Map<string, Configuration>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
  ) {}

  async effect(
    occurrenceId: string,
    effect: PluginHostEffectSpec,
    remainingMs = 5000,
  ): Promise<unknown> {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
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

  /** Tool names of the other packages installed in the profile, read fresh: they change without the settings. */
  async installedTools(occurrenceId: string): Promise<readonly string[]> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      includeInstalledTools: true,
    });
    return read.installedTools ?? [];
  }

  /** A GET of a remote spec saved to a file; the host asks the person about the destination. */
  fetcher(occurrenceId: string, remainingMs: number): Fetch {
    return async (remote, saveTo) => {
      try {
        const value = (await this.effect(
          occurrenceId,
          {
            kind: "network.request",
            destinationId: remote.destinationId,
            destinationRevision: remote.destinationRevision,
            method: "GET",
            url: remote.url,
            headers: { Accept: "application/json, application/yaml, text/yaml, */*" },
            body: "",
            saveTo,
          },
          Math.min(Math.max(remainingMs, 1000), 60000),
        )) as { statusCode?: number } | null;
        return { status: value?.statusCode ?? 0 };
      } catch (error) {
        throw new Refusal(
          `Could not load ${remote.name}: ${String(error).slice(0, 200)}. The destination must allow GET of ${remote.url} and set maxFileBytes (Plugins, Network destinations).`,
        );
      }
    };
  }
}
