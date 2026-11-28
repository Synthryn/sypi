import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { isRecord } from "./guards.ts";
import { configuration, SETUP, type Configuration, type Destination } from "./config.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal or failure with words the person or the model can act on. */
export class Refusal extends Error {}

export interface Reply {
  readonly status: number;
  readonly ms: number;
  readonly body: string;
  /** The host cut the body at the destination's size cap. */
  readonly truncated: boolean;
  /** Why the host did not hand over the body (redirect, credentialed response, encoding). */
  readonly withheld: string;
}

/** The host's request cap covers body and headers together. */
const REQUEST_BYTES = 16 * 1024;

/** The endpoint queries go to: the setting, else the address of the first POST destination. */
export function endpointOf(config: Configuration): string {
  if (config.endpoint !== "") return config.endpoint;
  return config.destinations.find((entry) => entry.method === "POST")?.url ?? "";
}

/** The POST destination that covers `url`: the longest matching prefix wins. */
export function destinationFor(config: Configuration, url: string): Destination {
  const found = config.destinations
    .filter((entry) => entry.method === "POST" && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];
  if (found) return found;
  const covered = config.destinations.filter((entry) => entry.method === "POST");
  throw new Refusal(
    covered.length === 0
      ? SETUP
      : `No POST destination covers ${url}. Covered: ${covered.map((entry) => entry.url).join(", ")}. Run “Connect an HTTP API” for this address.`,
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
      throw new Error("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 16) this.cache.clear();
    this.cache.set(key, parsed);
    return parsed;
  }

  /** POSTs a GraphQL request body to the endpoint through the destination that covers it. */
  async post(occurrenceId: string, config: Configuration, body: string): Promise<Reply> {
    const url = endpointOf(config);
    if (url === "") throw new Refusal(SETUP);
    const destination = destinationFor(config, url);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/graphql-response+json, application/json;q=0.9",
      ...(config.userAgent === "" ? {} : { "User-Agent": config.userAgent }),
    };
    if (Buffer.byteLength(body) + Buffer.byteLength(JSON.stringify(headers)) > REQUEST_BYTES)
      throw new Refusal(
        `The request is larger than the host's ${REQUEST_BYTES / 1024} KB limit for body and headers.`,
      );
    const started = performance.now();
    const result = await this.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: "POST",
        url,
        headers,
        body,
      },
      config.timeoutSeconds * 1000,
    );
    const ms = Math.round(performance.now() - started);
    if (result.status !== "completed")
      throw new Refusal(
        `Network ${result.status}${result.reason ? ` (${result.reason})` : ""}; if this was a mutation it may have been delivered, check the server before retrying`,
      );
    const value = isRecord(result.value) ? result.value : {};
    if (typeof value["statusCode"] !== "number") throw new Refusal("Invalid network response");
    return {
      status: value["statusCode"],
      ms,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      withheld: typeof value["bodyWithheld"] === "string" ? value["bodyWithheld"] : "",
    };
  }
}
