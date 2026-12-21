import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { MARKET_SETUP, type Configuration } from "./config.ts";

export type Effect = (effect: PluginHostEffectSpec, remainingMs?: number) => Promise<unknown>;
const TIMEOUT_MS = 20_000;

/** One GET below the index root, through the consented destination that covers it. */
export async function marketGet(
  effect: Effect,
  config: Configuration,
  path: string,
): Promise<string> {
  const url = `${config.marketUrl}${path}`;
  const covering = config.destinations
    .filter((entry) => entry.method === "GET" && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];
  if (!covering)
    throw new Error(
      config.destinations.some((entry) => entry.method === "GET")
        ? `No GET destination covers ${config.marketUrl}. Run “Connect an HTTP API” for it.`
        : MARKET_SETUP,
    );
  const value = (await effect(
    {
      kind: "network.request",
      destinationId: covering.destinationId,
      destinationRevision: covering.destinationRevision,
      method: "GET",
      url,
      headers: { Accept: "application/json" },
      body: "",
    },
    TIMEOUT_MS,
  )) as Record<string, unknown> | null;
  const status = value?.["statusCode"];
  if (typeof status !== "number") throw new Error("Invalid network response");
  if (typeof value?.["bodyWithheld"] === "string")
    throw new Error(`The host withheld the answer (${value["bodyWithheld"]}).`);
  if (value?.["truncated"] === true) throw new Error("The answer is larger than the host allows.");
  if (status < 200 || status >= 300) throw new Error(`The skills index answered ${status}.`);
  return typeof value?.["body"] === "string" ? value["body"] : "";
}
