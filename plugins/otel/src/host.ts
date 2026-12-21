import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, SETUP, type Configuration } from "./config.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal or failure with words the person can act on. */
class OtelError extends Error {}

/** What the plugin asks the host for: admitted effects, the package settings and the collector requests. */
export class Host {
  private readonly cache = new Map<string, Configuration>();
  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    return this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
  }

  /** The admitted profile's package settings, read once per configuration revision. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    const known = this.cache.get(key);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new OtelError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** POSTs JSON below the consented address; the host adds the API key itself. Resolves with the HTTP status. */
  async post(occurrenceId: string, config: Configuration, path: string, body: string) {
    const { destination } = config;
    if (!destination) throw new OtelError(SETUP);
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: "POST",
        url: `${destination.url}${path}`,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "sypi-otel",
        },
        body,
      },
      config.timeoutSeconds * 1000,
    );
    if (result.status !== "completed")
      throw new OtelError(
        `the request ${result.status === "failed" ? "failed" : `was ${result.status}`}${result.reason ? ` (${result.reason.slice(0, 80)})` : ""}`,
      );
    const value = result.value;
    const status =
      value !== null && typeof value === "object" && "statusCode" in value
        ? value["statusCode"]
        : undefined;
    if (typeof status !== "number") throw new OtelError("invalid network response");
    return status;
  }
}
