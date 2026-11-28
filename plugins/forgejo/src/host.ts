import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { ForgejoError, type HttpRequest, type HttpResponse, type Transport } from "./api.ts";
import { configuration, SETUP, type Configuration, type Destination } from "./config.ts";
import { record } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const USER_AGENT = "sypi-forgejo";

/** What the plugin asks the host for: admitted effects, the package settings and network requests. */
export class Host {
  private readonly cache = new Map<string, Configuration | null>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
  ) {}

  /** Admits and runs one effect; the result carries its own status. */
  async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 10000) {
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

  /** The admitted profile's package settings, read once per configuration revision; null while unconfigured. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration | null> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new ForgejoError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
  async required(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const config = await this.settings(occurrenceId, scope);
    if (!config) throw new ForgejoError(SETUP);
    return config;
  }

  /** The POST destination for `url`: an exact one, else the longest directory prefix that covers it. */
  static writeDestination(config: Configuration, url: string): Destination | undefined {
    const href = new URL(url).href;
    return (
      config.writes.find((entry) => !entry.prefix && new URL(entry.url).href === href) ??
      config.writes
        .filter((entry) => entry.prefix && href.startsWith(new URL(entry.url).href))
        .toSorted((a, b) => b.url.length - a.url.length)[0]
    );
  }

  /** Sends each request through the destination the user created and consented to. */
  transport(occurrenceId: string, config: Configuration): Transport {
    return async (request: HttpRequest): Promise<HttpResponse> => {
      const post = request.method === "POST";
      const target = post ? Host.writeDestination(config, request.url) : config.read;
      if (!target) throw new ForgejoError(missingWrite(request.url));
      const result = await this.effect(occurrenceId, {
        kind: "network.request",
        destinationId: target.destinationId,
        destinationRevision: target.destinationRevision,
        method: request.method,
        url: request.url,
        headers: { "User-Agent": USER_AGENT, ...request.headers },
        body: request.body,
      });
      if (result.status !== "completed")
        throw new ForgejoError(
          `Network ${result.status}${result.status === "failed" && post ? "; the request may have been delivered, check Forgejo before retrying" : ""}`,
          post && (result.status === "failed" || result.status === "unknown") ? "unknown" : "none",
        );
      const value = record(result.value);
      const status = value["statusCode"];
      if (typeof status !== "number")
        throw new ForgejoError("Invalid network response", post ? "unknown" : "none");
      return {
        status,
        body: typeof value["body"] === "string" ? value["body"] : "",
        truncated: value["truncated"] === true,
        ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
      };
    };
  }
}

export const missingWrite = (url: string): string =>
  `No POST destination covers ${url}. Create a POST destination for exactly this URL (or a directory prefix of it) and list it under "writes" in the package settings.`;
