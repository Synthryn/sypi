import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { TrackerError, type HttpRequest, type HttpResponse } from "./api.ts";
import { configuration, SETUP, type Configuration } from "./config.ts";
import { record } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const rank = (entry: { method: string }) => (entry.method === "GET" ? 0 : 1);

/** The API root: under the configured address, else under the address of the shortest GET destination (any, failing that). */
export function apiRoot(config: Configuration): string {
  const fallback = config.destinations.toSorted(
    (a, b) => rank(a) - rank(b) || a.url.length - b.url.length,
  )[0]?.url;
  const base = (config.baseUrl || fallback || "").replace(/\/+$/u, "").replace(/\/api\/0$/u, "");
  return `${base}/api/0`;
}

/** The destination that covers `url` for `method`: the longest matching prefix wins. */
export const destinationFor = (config: Configuration, method: string, url: string) =>
  config.destinations
    .filter((entry) => entry.method === method && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];

export const coverage = (config: Configuration, method: string): string =>
  `No ${method} destination covers ${apiRoot(config)}/. ${SETUP}`;

/** What the plugin asks the host for: admitted effects, the package settings and network requests. */
export class Host {
  private readonly cache = new Map<string, Configuration | null>();
  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  /** Admits and runs one effect; the caller reads the status of what comes back. */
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

  /** The admitted profile's package settings, null while the tracker is not connected. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration | null> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new TrackerError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
  async required(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const config = await this.settings(occurrenceId, scope);
    if (!config) throw new TrackerError(SETUP);
    return config;
  }

  /** Sends one request through the destination that covers it. */
  async send(
    occurrenceId: string,
    config: Configuration,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    const destination = destinationFor(config, request.method, request.url);
    if (!destination) throw new TrackerError(coverage(config, request.method));
    const write = request.method !== "GET";
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: request.method,
        url: request.url,
        headers: {
          Accept: "application/json",
          ...(write ? { "Content-Type": "application/json" } : {}),
        },
        body: request.body ?? "",
        responseHeaders: true,
      },
      config.timeoutSeconds * 1000,
    );
    // A write that failed in transit may still have been applied.
    const unknown = write ? "unknown" : "none";
    if (result.status !== "completed")
      throw new TrackerError(
        `Network ${result.status}${write && result.status === "failed" ? "; the request may have been delivered, check the tracker before retrying" : ""}`,
        result.status === "failed" || result.status === "unknown" ? unknown : "none",
      );
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number") throw new TrackerError("Invalid network response", unknown);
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
