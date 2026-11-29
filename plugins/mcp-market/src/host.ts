import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, SETUP, type Configuration, type Destination } from "./config.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal or failure with words the person or the model can act on. */
export class MarketError extends Error {}

/** The GET destination that covers `url`: the longest matching prefix wins. */
export function destinationFor(config: Configuration, url: string): Destination {
  const found = config.destinations
    .filter((entry) => entry.method === "GET" && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];
  if (found) return found;
  const covered = config.destinations.filter((entry) => entry.method === "GET");
  throw new MarketError(
    covered.length === 0
      ? SETUP
      : `No GET destination covers ${url}. Covered: ${[...new Set(covered.map((entry) => entry.url))].join(", ")}. Run “Connect an HTTP API” for this address.`,
  );
}

/** What the plugin asks the host for: admitted effects, the package settings and one GET at a time. */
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
      throw new MarketError("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** GETs `url` through the destination that covers it and returns the body text. */
  async get(occurrenceId: string, config: Configuration, url: string): Promise<string> {
    const destination = destinationFor(config, url);
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: "GET",
        url,
        headers: {},
        body: "",
      },
      config.timeoutSeconds * 1000,
    );
    if (result.status !== "completed")
      throw new MarketError(
        `Network ${result.status}${result.reason ? ` (${result.reason})` : ""}`,
      );
    const value = (result.value ?? {}) as Record<string, unknown>;
    if (typeof value["statusCode"] !== "number") throw new MarketError("Invalid network response");
    const withheld = typeof value["bodyWithheld"] === "string" ? value["bodyWithheld"] : "";
    if (withheld !== "") throw new MarketError(`The host withheld ${url} (${withheld}).`);
    if (value["statusCode"] < 200 || value["statusCode"] >= 300)
      throw new MarketError(`${url} answered ${value["statusCode"]}.`);
    if (value["truncated"] === true)
      throw new MarketError(`${url} is larger than the host allows.`);
    return typeof value["body"] === "string" ? value["body"] : "";
  }
}
