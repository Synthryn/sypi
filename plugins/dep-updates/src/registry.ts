import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { latestOf } from "./cargo.ts";
import { SETUP, type Configuration } from "./config.ts";
import type { Registry } from "./scan.ts";

const CRATES = "https://crates.io/api/v1/crates/";

/** Runs one admitted effect and answers its value. */
export type Effect = (spec: PluginHostEffectSpec, remainingMs: number) => Promise<unknown>;

/** The consented destination that covers `url` for `method`: the longest matching prefix wins. */
export const destinationFor = (config: Configuration, method: string, url: string) =>
  config.destinations
    .filter((entry) => entry.method === method && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];

/** The newest release of a crate, asked of crates.io through a consented GET destination. */
export function crateRegistry(effect: Effect, config: Configuration): Registry {
  return async (name) => {
    const url = `${CRATES}${encodeURIComponent(name)}`;
    const destination = destinationFor(config, "GET", url);
    if (!destination) throw new Error(SETUP);
    const value = await effect(
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method: "GET",
        url,
        headers: { "User-Agent": "sypi-dep-updates", Accept: "application/json" },
        body: "",
      },
      20_000,
    );
    const answer = value && typeof value === "object" ? value : {};
    const status = "statusCode" in answer ? answer.statusCode : undefined;
    if (typeof status !== "number") throw new Error("Invalid network response");
    if (status !== 200) throw new Error(`crates.io answered ${status} for ${name}`);
    const body = "body" in answer && typeof answer.body === "string" ? answer.body : "";
    const latest = latestOf(body);
    if (latest === "") throw new Error(`crates.io gave no version for ${name}`);
    return latest;
  };
}

/** The promise's value, or undefined when `ms` pass first (the work carries on and is cached). */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  const { promise: late, resolve } = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => resolve(undefined), Math.max(0, ms));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
