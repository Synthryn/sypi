import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { NotionError, type HttpRequest, type HttpResponse } from "./api.ts";
import { configuration, SETUP, type Configuration } from "./config.ts";
import { record } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** Every request pins this API version, so Notion's later changes never reach the package. */
export const NOTION_VERSION = "2022-06-28";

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

  /** The admitted profile's package settings, null while Notion is not connected. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration | null> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new NotionError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
  async required(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const config = await this.settings(occurrenceId, scope);
    if (!config) throw new NotionError(SETUP);
    return config;
  }

  /** The destination that covers `url` for `method`: the longest matching prefix wins. */
  static destination(config: Configuration, method: HttpRequest["method"], url: string) {
    return config.destinations
      .filter((entry) => entry.method === method && url.startsWith(entry.url))
      .toSorted((a, b) => b.url.length - a.url.length)[0];
  }

  /** Sends one request through the destination that covers it; the host adds the token itself. */
  async send(
    occurrenceId: string,
    config: Configuration,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    const url = `${config.baseUrl}${request.path}`;
    const destination = Host.destination(config, request.method, url);
    if (!destination) throw new NotionError(coverage(config, request.method));
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: request.method,
        url,
        headers: {
          Accept: "application/json",
          "Notion-Version": NOTION_VERSION,
          ...(request.body === "" ? {} : { "Content-Type": "application/json" }),
        },
        body: request.body,
        responseHeaders: true,
      },
      config.timeoutSeconds * 1000,
    );
    // A write that failed in transit may still have been applied.
    const unknown = request.mutating ? "unknown" : "none";
    if (result.status !== "completed")
      throw new NotionError(
        `Network ${result.status}${request.mutating && result.status === "failed" ? "; the request may have been delivered, check Notion before retrying" : ""}`,
        result.status === "failed" || result.status === "unknown" ? unknown : "none",
      );
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number") throw new NotionError("Invalid network response", unknown);
    return {
      status,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
    };
  }
}

export const coverage = (config: Configuration, method: string): string =>
  `No ${method} destination covers ${config.baseUrl}/. ${SETUP}`;
