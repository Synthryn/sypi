import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { LinearError, type HttpRequest, type HttpResponse } from "./api.ts";
import { configuration, SETUP, type Configuration } from "./config.ts";
import { record } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What the plugin asks the host for: admitted effects, the package settings and network requests. */
export class Host {
  private readonly cache = new Map<string, Configuration | null>();
  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  /** Admits and runs one effect. */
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

  /** The admitted profile's package settings, null while Linear is not connected. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration | null> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new LinearError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
  async required(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const config = await this.settings(occurrenceId, scope);
    if (!config) throw new LinearError(SETUP);
    return config;
  }

  /** The destination that covers `url` for POST: the longest matching prefix wins. */
  static destination(config: Configuration, url: string) {
    return config.destinations
      .filter((entry) => entry.method === "POST" && url.startsWith(entry.url))
      .toSorted((a, b) => b.url.length - a.url.length)[0];
  }

  /** POSTs a GraphQL document to the endpoint through the destination that covers it. */
  async send(
    occurrenceId: string,
    config: Configuration,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    const destination = Host.destination(config, config.endpoint);
    if (!destination) throw new LinearError(coverage(config));
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: "POST",
        url: config.endpoint,
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: request.body,
        responseHeaders: true,
      },
      config.timeoutSeconds * 1000,
    );
    // A mutation that failed in transit may still have been applied.
    const unknown = request.mutating ? "unknown" : "none";
    if (result.status !== "completed")
      throw new LinearError(
        `Network ${result.status}${request.mutating && result.status === "failed" ? "; the request may have been delivered, check Linear before retrying" : ""}`,
        result.status === "failed" || result.status === "unknown" ? unknown : "none",
      );
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number") throw new LinearError("Invalid network response", unknown);
    const headers: Record<string, string> = {};
    for (const [name, header] of Object.entries(record(value["headers"])))
      if (typeof header === "string") headers[name] = header;
    return {
      status,
      headers,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
    };
  }
}

export const coverage = (config: Configuration): string =>
  `No POST destination covers ${config.endpoint}. ${SETUP}`;
