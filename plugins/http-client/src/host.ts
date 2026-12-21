import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import {
  configuration,
  SETUP,
  type Configuration,
  type Destination,
  type Method,
} from "./config.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal or failure with words the person or the model can act on. */
export class HttpError extends Error {}

export interface Sent {
  readonly method: Method;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}
export interface Reply {
  readonly status: number;
  readonly ms: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The host cut the body at the destination's size cap. */
  readonly truncated: boolean;
  /** Why the host did not hand over the body (redirect, credentialed response, encoding). */
  readonly withheld: string;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The destination that covers `method` + `url`: the longest matching prefix wins. */
export function destinationFor(config: Configuration, method: Method, url: string): Destination {
  const found = config.destinations
    .filter((entry) => entry.method === method && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];
  if (found) return found;
  const covered = [...new Set(config.destinations.map((entry) => `${entry.method} ${entry.url}`))];
  throw new HttpError(
    `No ${method} destination covers ${url}. ${
      covered.length === 0
        ? SETUP
        : `Covered: ${covered.join(", ")}. Run “Connect an HTTP API” for this address.`
    }`,
  );
}

/** What the plugin asks the host for: the package settings and one network request at a time. */
export class Host {
  private readonly cache = new Map<string, Configuration>();
  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs: number) {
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

  /** The admitted profile's package settings (defaults while nothing is connected). */
  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const key = JSON.stringify([scope.profileId, scope.configRevision]);
    const known = this.cache.get(key);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new HttpError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** Sends the request through the destination that covers it and times the host's work. */
  async send(occurrenceId: string, config: Configuration, sent: Sent): Promise<Reply> {
    const destination = destinationFor(config, sent.method, sent.url);
    const limit = config.timeoutSeconds * 1000;
    const effect: PluginHostEffectSpec = {
      kind: "network.request",
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      method: sent.method,
      url: sent.url,
      headers: sent.headers,
      body: sent.body,
      responseHeaders: true,
    };
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: limit,
      effect,
    });
    const started = performance.now();
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    const ms = Math.round(performance.now() - started);
    if (result.status !== "completed")
      throw new HttpError(
        `Network ${result.status}${result.reason ? ` (${result.reason})` : ""}${
          sent.method === "GET"
            ? ""
            : "; the request may have been delivered, check the server before retrying"
        }`,
      );
    const value = record(result.value);
    if (typeof value["statusCode"] !== "number") throw new HttpError("Invalid network response");
    const headers: Record<string, string> = {};
    for (const [name, header] of Object.entries(record(value["headers"])))
      if (typeof header === "string") headers[name] = header;
    return {
      status: value["statusCode"],
      ms,
      headers,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      withheld: typeof value["bodyWithheld"] === "string" ? value["bodyWithheld"] : "",
    };
  }
}
