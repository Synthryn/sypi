import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { PlaneError, type HttpRequest, type HttpResponse } from "./api.ts";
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

  /** Admits and runs one effect; a failure is an error carrying whether a write may have landed. */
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

  /** The admitted profile's package settings, null while Plane is not connected. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration | null> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new PlaneError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
  async required(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const config = await this.settings(occurrenceId, scope);
    if (!config) throw new PlaneError(SETUP);
    return config;
  }

  /** A network request through the destination that covers it: reads the read one, writes a folder or URL they cover. */
  async send(
    occurrenceId: string,
    config: Configuration,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    const destination =
      request.method === "GET"
        ? config.read
        : config.writes.find(
            (entry) => entry.method === request.method && request.url.startsWith(entry.url),
          );
    if (!destination)
      throw new PlaneError(
        `No ${request.method} destination covers ${request.url}. Run “Connect a work tracker” again, or add one for it under Destinations and list it under "writes" in the package settings.`,
      );
    const write = request.method !== "GET";
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body,
      },
      10000,
    );
    if (result.status !== "completed")
      throw new PlaneError(
        `Network ${result.status}${write && result.status === "failed" ? "; the request may have been delivered, check Plane before retrying" : ""}`,
        write && (result.status === "failed" || result.status === "unknown") ? "unknown" : "none",
      );
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number")
      throw new PlaneError("Invalid network response", write ? "unknown" : "none");
    return {
      status,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
    };
  }
}
