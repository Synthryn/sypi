import { isPluginHostId, isRecord } from "@synthryn/sypi/sdk/host";
import { ENGINE_IDS, ENGINES, type EngineId } from "./engines/index.ts";

export interface Destination {
  destinationId: string;
  destinationRevision: string;
}
interface EngineSettings extends Destination {
  /** The URL the destination was provisioned for; the engine's public endpoint when omitted. */
  endpoint: string;
  /** Query parameters the engine adds to every search (SearXNG only). */
  params: Readonly<Record<string, string>>;
}
interface FetchSettings extends Destination {
  /** Bytes of a page `web.fetch` returns when the call names no `maxBytes`. */
  pageBytes: number;
  /** Look for the page's llms.txt or a Markdown alternate before converting its HTML. */
  preferLlmsTxt: boolean;
}
export interface Configuration {
  fetch: FetchSettings;
  search?: {
    /** Results `web.search` returns when the call names no `limit`. */
    defaultResults: number;
    /** How long one engine request may take. */
    timeoutSeconds: number;
    /** Least pause between two engine requests. */
    minIntervalMs: number;
    /** The one engine `web.search` uses when the call names none, with no hand-over to another; unset uses `order`. */
    engine?: EngineId;
    /** Engines in the order they are tried; an engine that fails or finds nothing hands over to the next. */
    order: EngineId[];
    engines: Partial<Record<EngineId, EngineSettings>>;
  };
}

/** The host's own destination class for public pages: https GET, consent per origin. */
export const PUBLIC_WEB: Destination = {
  destinationId: "host:public-web",
  destinationRevision: "1",
};

export const SETUP_HINT =
  'search settings look like {"order":["tavily","duckduckgo"],"engines":{"duckduckgo":{"destinationId":"…","destinationRevision":"…"}}}';

const bad = (what: string): never => {
  throw new Error(`Invalid search/fetch configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  isRecord(value) ? value : bad(`${what} must be an object`);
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

function whole(value: unknown, what: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)
    bad(`${what} must be a whole number from ${min} to ${max}`);
  return value as number;
}
/** SearXNG's own search options; each is sent as the query parameter of the same name. */
function searxngParams(entry: Record<string, unknown>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const key of ["categories", "engines", "language"]) {
    const value = entry[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !/^[\w,.-]{1,200}$/u.test(value))
      bad(`searxng ${key} must be a short list of names without spaces`);
    params[key] = value as string;
  }
  if (entry["safesearch"] !== undefined)
    params["safesearch"] = String(whole(entry["safesearch"], "searxng safesearch", 0, 2, 0));
  return params;
}

const FLAT_FETCH = { preferLlmsTxt: "preferLlmsTxt", pageBytes: "pageBytes" } as const;
const FLAT_SEARCH = {
  engine: "searchEngine",
  defaultResults: "defaultResults",
  timeoutSeconds: "timeoutSeconds",
  minIntervalMs: "minIntervalMs",
} as const;
const FORM_KEYS = [
  "destinations",
  "fetchDestination",
  "searchDestination",
  "searchEndpoint",
  ...Object.values(FLAT_FETCH),
  ...Object.values(FLAT_SEARCH),
];

/** The Settings form's flat keys, expressed as the `fetch` and `search` objects; an object written by hand wins field by field. */
function fromForm(input: Record<string, unknown>): Record<string, unknown> {
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed)) bad("destinations must be a list");
  const named = (what: string, key: string) => {
    const id = input[key];
    if (id === undefined) return undefined;
    const found = (listed as unknown[]).find(
      (entry) =>
        entry && typeof entry === "object" && (entry as Destination)["destinationId"] === id,
    ) as Destination | undefined;
    if (!found)
      bad(`${what} destination ${JSON.stringify(id)} is not among the connected destinations`);
    return {
      destinationId: found?.destinationId,
      destinationRevision: found?.destinationRevision,
    };
  };
  const pick = (map: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(map).flatMap(([field, key]) =>
        input[key] === undefined ? [] : [[field, input[key]]],
      ),
    );
  const out = Object.fromEntries(Object.entries(input).filter(([key]) => !FORM_KEYS.includes(key)));
  const fetchDestination = named("fetch", "fetchDestination");
  const fetch = { ...fetchDestination, ...pick(FLAT_FETCH), ...(input["fetch"] as object) };
  if (input["fetch"] !== undefined || Object.keys(fetch).length > 0) out["fetch"] = fetch;
  const searchDestination = named("search", "searchDestination");
  if (input["search"] === undefined && !searchDestination) return out;
  const search = { ...pick(FLAT_SEARCH), ...(input["search"] as object) } as Record<
    string,
    unknown
  >;
  if (searchDestination) {
    const engine = input["searchEngine"];
    if (typeof engine !== "string") bad("searchDestination needs searchEngine");
    const address = input["searchEndpoint"];
    search["engines"] = {
      [engine as string]: {
        ...searchDestination,
        ...(address === undefined ? {} : { endpoint: address }),
      },
      ...(search["engines"] as object),
    };
  }
  out["search"] = search;
  return out;
}

export function configuration(settings: unknown): Configuration {
  const value = settings === null ? {} : record(settings, "settings");
  only(value, ["fetch", "search", ...FORM_KEYS], "settings");
  const input = fromForm(value);
  const fetch = ((): Configuration["fetch"] => {
    const raw = record(input["fetch"] ?? {}, "fetch");
    // Without a destination of its own, `web.fetch` reads the public web.
    const open = raw["destinationId"] === undefined && raw["destinationRevision"] === undefined;
    const { entry, destinationId, destinationRevision } = destination(
      open ? { ...raw, ...PUBLIC_WEB } : raw,
      "fetch",
      ["pageBytes", "preferLlmsTxt"],
    );
    if (entry["preferLlmsTxt"] !== undefined && typeof entry["preferLlmsTxt"] !== "boolean")
      bad("fetch preferLlmsTxt must be true or false");
    return {
      destinationId,
      destinationRevision,
      pageBytes: whole(entry["pageBytes"], "fetch pageBytes", 1024, 32768, 12000),
      // On the public web each extra look would be one more request to approve.
      preferLlmsTxt: open ? entry["preferLlmsTxt"] === true : entry["preferLlmsTxt"] !== false,
    };
  })();
  const config: Configuration = { fetch };
  if (input["search"] !== undefined) {
    const search = record(input["search"], "search");
    only(
      search,
      ["engine", "order", "engines", "defaultResults", "timeoutSeconds", "minIntervalMs"],
      "search",
    );
    const configured = record(search["engines"], "search engines");
    const engines: Partial<Record<EngineId, EngineSettings>> = {};
    for (const [id, raw] of Object.entries(configured)) {
      if (!ENGINE_IDS.includes(id as EngineId))
        bad(`unknown search engine ${id}; use ${ENGINE_IDS.join(", ")}`);
      const engine = ENGINES[id as EngineId];
      const { entry, destinationId, destinationRevision } = destination(
        raw,
        id,
        id === "searxng"
          ? ["endpoint", "categories", "engines", "language", "safesearch"]
          : ["endpoint"],
      );
      const url = entry["endpoint"] ?? engine.endpoint;
      engines[id as EngineId] = {
        destinationId,
        destinationRevision,
        endpoint: endpoint(url ?? bad(`${id} needs an endpoint`), id),
        params: id === "searxng" ? searxngParams(entry) : {},
      };
    }
    const order = search["order"] ?? ENGINE_IDS.filter((id) => engines[id]);
    if (!Array.isArray(order) || order.length === 0) bad("search order must list engines");
    for (const id of order as unknown[])
      if (!ENGINE_IDS.includes(id as EngineId) || !engines[id as EngineId])
        bad(`search order names ${String(id)}, which is not configured in engines`);
    if (new Set(order as string[]).size !== (order as unknown[]).length)
      bad("search order lists an engine twice");
    const engine = search["engine"];
    if (
      engine !== undefined &&
      (!ENGINE_IDS.includes(engine as EngineId) || !engines[engine as EngineId])
    )
      bad(`search engine ${JSON.stringify(engine)} must be one of the configured engines`);
    config.search = {
      ...(engine === undefined ? {} : { engine: engine as EngineId }),
      order: order as EngineId[],
      engines,
      defaultResults: whole(search["defaultResults"], "search defaultResults", 1, 10, 8),
      timeoutSeconds: whole(search["timeoutSeconds"], "search timeoutSeconds", 1, 60, 10),
      minIntervalMs: whole(search["minIntervalMs"], "search minIntervalMs", 0, 10000, 0),
    };
  }
  return config;
}
