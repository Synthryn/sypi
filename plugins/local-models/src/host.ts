import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import {
  configuration,
  SETUP,
  type Configuration,
  type Destination,
  type Method,
} from "./config.ts";
import { isRecord } from "./guards.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal or failure with words the person or the model can act on. */
export class Refusal extends Error {}

export interface Reply {
  readonly status: number;
  readonly body: string;
  /** The host cut the body at the destination's size cap. */
  readonly truncated: boolean;
}

/** The destination of `method` that covers `url`: the longest matching prefix wins. */
export function destinationFor(config: Configuration, method: Method, url: string): Destination {
  const found = config.destinations
    .filter((entry) => entry.method === method && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];
  if (found) return found;
  const covered = config.destinations.filter((entry) => entry.method === method);
  throw new Refusal(
    covered.length === 0
      ? SETUP
      : `No ${method} destination covers ${url}. Covered: ${covered.map((entry) => entry.url).join(", ")}. Run “Connect an HTTP API” for this address.`,
  );
}

/** What the plugin asks the host for: the package settings and network requests. */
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
      throw new Error("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** One request to `url` through the destination that covers it; a body is JSON text. */
  async send(
    occurrenceId: string,
    config: Configuration,
    method: Method,
    url: string,
    body: string,
    ms: number,
  ): Promise<Reply> {
    const destination = destinationFor(config, method, url);
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(body === "" ? {} : { "Content-Type": "application/json" }),
      ...(config.userAgent === "" ? {} : { "User-Agent": config.userAgent }),
    };
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method,
        url,
        headers,
        body,
      },
      ms,
    );
    if (result.status !== "completed")
      throw new Refusal(
        `${method} ${url}: network ${result.status}${result.reason ? ` (${result.reason})` : ""}. Is the server running?`,
      );
    const value = isRecord(result.value) ? result.value : {};
    if (typeof value["statusCode"] !== "number") throw new Refusal("Invalid network response");
    return {
      status: value["statusCode"],
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
    };
  }
}
