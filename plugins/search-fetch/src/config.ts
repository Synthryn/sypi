import { isPluginHostId } from "sypi/sdk/host";
import { ENGINE_IDS, ENGINES, type EngineId } from "./engines.ts";

export interface Destination {
  destinationId: string;
  destinationRevision: string;
}
export interface EngineSettings extends Destination {
  /** The URL the destination was provisioned for; the engine's public endpoint when omitted. */
  endpoint: string;
}
export interface Configuration {
  fetch?: Destination;
  search?: {
    /** Engines in the order they are tried; an engine that fails or finds nothing hands over to the next. */
    order: EngineId[];
    engines: Partial<Record<EngineId, EngineSettings>>;
  };
}

export const SETUP_HINT =
  'search settings look like {"order":["tavily","duckduckgo"],"engines":{"duckduckgo":{"destinationId":"…","destinationRevision":"…"}}}';

const bad = (what: string): never => {
  throw new Error(`Invalid search/fetch configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(`${what} must be an object`);
const only = (value: Record<string, unknown>, keys: readonly string[], what: string) => {
  for (const key of Object.keys(value))
    if (!keys.includes(key)) bad(`unknown field ${key} in ${what}`);
};
function destination(value: unknown, what: string, extra: readonly string[] = []) {
  const entry = record(value, what);
  only(entry, ["destinationId", "destinationRevision", ...extra], what);
  const { destinationId, destinationRevision } = entry;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad(`${what} needs destinationId and destinationRevision`);
  return {
    entry,
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
  };
}
function endpoint(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length > 4096)
    return bad(`${what} endpoint must be a URL`);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    bad(`${what} endpoint must be an http(s) URL without credentials or fragment`);
  return url.href;
}

export function configuration(value: unknown): Configuration {
  if (value === null) return {};
  const input = record(value, "settings");
  only(input, ["fetch", "search"], "settings");
  const config: Configuration = {};
  if (input["fetch"] !== undefined) {
    const { destinationId, destinationRevision } = destination(input["fetch"], "fetch");
    config.fetch = { destinationId, destinationRevision };
  }
  if (input["search"] !== undefined) {
    const search = record(input["search"], "search");
    only(search, ["order", "engines"], "search");
    const configured = record(search["engines"], "search engines");
    const engines: Partial<Record<EngineId, EngineSettings>> = {};
    for (const [id, raw] of Object.entries(configured)) {
      if (!ENGINE_IDS.includes(id as EngineId))
        bad(`unknown search engine ${id}; use ${ENGINE_IDS.join(", ")}`);
      const engine = ENGINES[id as EngineId];
      const { entry, destinationId, destinationRevision } = destination(raw, id, ["endpoint"]);
      const url = entry["endpoint"] ?? engine.endpoint;
      engines[id as EngineId] = {
        destinationId,
        destinationRevision,
        endpoint: endpoint(url ?? bad(`${id} needs an endpoint`), id),
      };
    }
    const order = search["order"] ?? ENGINE_IDS.filter((id) => engines[id]);
    if (!Array.isArray(order) || order.length === 0) bad("search order must list engines");
    for (const id of order as unknown[])
      if (!ENGINE_IDS.includes(id as EngineId) || !engines[id as EngineId])
        bad(`search order names ${String(id)}, which is not configured in engines`);
    if (new Set(order as string[]).size !== (order as unknown[]).length)
      bad("search order lists an engine twice");
    config.search = { order: order as EngineId[], engines };
  }
  return config;
}
