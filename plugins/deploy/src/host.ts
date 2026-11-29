import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, SETUP, type Configuration } from "./config.ts";
import { parseLenient } from "./lenient.ts";
import { DeployError, clip, list, record, text } from "./models.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export interface Reply {
  readonly status: number;
  /** The body as JSON; a body the host cut keeps what was fully read. Undefined when it is not JSON. */
  readonly json: unknown;
  readonly text: string;
  /** The host cut the body at its size cap. */
  readonly truncated: boolean;
}
/** The one way providers reach their APIs; every call goes through a consented destination. */
export interface Net {
  send(method: Method, url: string, body?: unknown): Promise<Reply>;
}

const HINT: Readonly<Record<number, string>> = {
  401: "the API token is missing, wrong or revoked",
  403: "the API token may not do this",
  404: "not found (check the project and the token's team or account)",
  429: "the rate limit was reached; wait a minute",
};

/** What the plugin asks the host for: admitted effects, the package settings and network requests. */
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
      throw new DeployError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** Network access for one occurrence: each request uses the destination that covers its method and URL (longest prefix wins). */
  net(occurrenceId: string, config: Configuration): Net {
    return {
      send: async (method, url, body) => {
        const destination = config.destinations
          .filter((entry) => entry.method === method && url.startsWith(entry.url))
          .toSorted((a, b) => b.url.length - a.url.length)[0];
        if (!destination) throw new DeployError(`${SETUP} (${method} ${new URL(url).origin})`);
        const result = await this.effect(
          occurrenceId,
          {
            kind: "network.request",
            destinationId: destination.destinationId,
            destinationRevision: destination.destinationRevision,
            method,
            url,
            headers: {
              Accept: "application/json",
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            body: body === undefined ? "" : JSON.stringify(body),
            responseHeaders: true,
          },
          config.timeoutSeconds * 1000,
        );
        const sent =
          method === "GET"
            ? ""
            : "; the request may have been delivered, check the dashboard before retrying";
        if (result.status !== "completed")
          throw new DeployError(
            `Network ${result.status} for ${method} ${new URL(url).host}${sent}`,
          );
        const value = record(result.value);
        const status = value["statusCode"];
        if (typeof status !== "number") throw new DeployError("Invalid network response");
        const withheld = text(value["bodyWithheld"]);
        const raw = text(value["body"]);
        // A destination that withholds credentialed bodies still reports the status of a write.
        if (withheld && method === "GET" && status >= 200 && status < 300)
          throw new DeployError(
            `The host withheld the response body (${withheld}); the destination must allow credentialed response bodies.`,
          );
        let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
        try {
          parsed = parseLenient(raw);
        } catch {
          // not JSON
        }
        if (status < 200 || status >= 300) {
          const error = record(parsed.value);
          const detail =
            text(record(error["error"])["message"]) ||
            text(error["error"]) ||
            text(error["message"]) ||
            text(record(list(error["errors"])[0])["message"]);
          throw new DeployError(
            [`HTTP ${status} from ${new URL(url).host}`, clip(detail, 200), HINT[status]]
              .filter(Boolean)
              .join(": "),
          );
        }
        return {
          status,
          json: parsed.value,
          text: raw,
          truncated: value["truncated"] === true || (!parsed.complete && raw !== ""),
        };
      },
    };
  }
}
