import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { SlackError, type HttpRequest, type HttpResponse } from "./api.ts";
import { configuration, SETUP, type Configuration } from "./config.ts";
import { record } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const NO_TOKEN =
  "No Slack token is stored. Enter it under Settings → Plugins → Package secrets → Slack token (a bot token xoxb-… or a user token xoxp-…; search needs a user token).";

/** What the plugin asks the host for: admitted effects, the package settings, the token and network requests. */
export class Host {
  private readonly cache = new Map<string, Configuration | null>();
  /** The token read for an occurrence; an occurrence is one call or press, so a rotated token is picked up. */
  private readonly tokens = new Map<string, string>();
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

  /** The admitted profile's package settings, null while Slack is not connected. */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration | null> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new SlackError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }
  /** The package settings for a wake, reply or offer the host issued: no session scope exists to compare. */
  async channelSettings(occurrenceId: string): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    const parsed = configuration(captured.configuration);
    if (!parsed) throw new SlackError(SETUP);
    return parsed;
  }
  async required(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const config = await this.settings(occurrenceId, scope);
    if (!config) throw new SlackError(SETUP);
    return config;
  }

  /** The destination that covers `url` for POST: the longest matching prefix wins. */
  static destination(config: Configuration, url: string) {
    return config.destinations
      .filter((entry) => entry.method === "POST" && url.startsWith(entry.url))
      .toSorted((a, b) => b.url.length - a.url.length)[0];
  }

  private async token(occurrenceId: string): Promise<string> {
    const known = this.tokens.get(occurrenceId);
    if (known !== undefined) return known;
    const done = await this.effect(occurrenceId, {
      kind: "secret.read",
      secretId: "token",
      name: "",
    });
    const secret = record(done.value)["secret"];
    if (done.status !== "completed" || typeof secret !== "string" || secret.trim() === "")
      throw new SlackError(NO_TOKEN);
    if (this.tokens.size >= 8) this.tokens.clear();
    this.tokens.set(occurrenceId, secret.trim());
    return secret.trim();
  }

  /** POSTs one Web API method as a form: Slack takes the token as a form field, which the host would not let a header carry. */
  async send(
    occurrenceId: string,
    config: Configuration,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    const url = `${config.endpoint}/${request.method}`;
    const destination = Host.destination(config, url);
    if (!destination) throw new SlackError(coverage(config));
    // Socket Mode refuses a token in the form: the host signs that one call from its own credential store.
    const hostSigned = request.method === SOCKET_METHOD;
    if (hostSigned && destination.url.replace(/\/+$/u, "") !== url)
      throw new SlackError(socketSetup(config));
    const token = hostSigned ? undefined : await this.token(occurrenceId);
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: "POST",
        url,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        },
        body: new URLSearchParams(
          token === undefined ? request.params : { ...request.params, token },
        ).toString(),
        responseHeaders: true,
      },
      config.timeoutSeconds * 1000,
    );
    // A message that failed in transit may still have been delivered.
    const unknown = request.mutating ? "unknown" : "none";
    if (result.status !== "completed")
      throw new SlackError(
        `Network ${result.status}${request.mutating && result.status === "failed" ? "; the message may have been delivered, check Slack before retrying" : ""}`,
        result.status === "failed" || result.status === "unknown" ? unknown : "none",
      );
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number") throw new SlackError("Invalid network response", unknown);
    const headers: Record<string, string> = {};
    for (const [name, header] of Object.entries(record(value["headers"])))
      if (typeof header === "string") headers[name.toLowerCase()] = header;
    return {
      status,
      headers,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
    };
  }
}

/** The one Web API method that opens the Socket Mode link. */
export const SOCKET_METHOD = "apps.connections.open";
const socketSetup = (config: Configuration): string =>
  `Receiving messages needs the app-level token (xapp-…, scope connections:write) held by the host: run the palette action “Connect an HTTP API” with the address ${config.endpoint}/${SOCKET_METHOD}, scheme Bearer and that token.`;

export const coverage = (config: Configuration): string =>
  `No POST destination covers ${config.endpoint}/. ${SETUP}`;
