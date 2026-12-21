import { isPluginHostId } from "@synthryn/sypi/sdk/host";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { idOf } from "./models.ts";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is read. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The API root every request goes to; each destination must cover it. */
  readonly baseUrl: string;
  /** Rows a search or a database query returns when the call gives no limit. */
  readonly limit: number;
  /** Blocks one page read fetches before it stops (nested blocks count). */
  readonly readBlocks: number;
  /** Characters of a page's Markdown one tool result holds. */
  readonly readChars: number;
  /** Page or database a new page goes under when a call or `/notion new` names none; empty means none. */
  readonly parent: string;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "Notion is not connected. Run the palette action “Connect an HTTP API” with the address https://api.notion.com " +
  "and your Notion internal integration token as the token (the `Bearer` scheme), or list consented GET, POST and PATCH destinations " +
  'under "destinations" in the package settings. Then share the pages you want with the integration in Notion (••• > Connections).';

/** What the manifest declares for the settings form: the same bounds, defaults and keys the host validates and draws. */
const declared: readonly {
  readonly id: string;
  readonly kind: string;
  readonly min?: number;
  readonly max?: number;
  readonly default?: unknown;
}[] = manifest.settings;
const integers = declared.filter((field) => field.kind === "integer");
const RANGES: Readonly<Record<string, readonly [number, number]>> = Object.fromEntries(
  integers.map((field) => [field.id, [field.min ?? 0, field.max ?? 0] as const]),
);
const DEFAULTS = {
  baseUrl: "https://api.notion.com",
  parent: "",
  ...Object.fromEntries(integers.map((field) => [field.id, field.default])),
} as Omit<Configuration, "destinations">;
const KNOWN = ["destinations", ...declared.map((field) => field.id)];

const bad = (what: string): never => {
  throw new Error(`Invalid Notion configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);

function destination(entry: unknown): Destination {
  const item = record(entry, "a destination must be an object");
  const { destinationId, destinationRevision, method, url } = item;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad("a destination needs destinationId and destinationRevision");
  if (typeof method !== "string" || !METHODS.includes(method))
    bad("a destination method is unknown");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    bad("a destination url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: method as Destination["method"],
    url: String(url),
  };
}

/** The settings object, or null while the package has not been connected (no destinations). */
export function configuration(value: unknown): Configuration | null {
  if (value === null || value === undefined) return null;
  const input = record(value, "expected an object");
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 32) bad("destinations must be a list");
  const destinations = (listed as unknown[]).map(destination);
  if (destinations.length === 0) return null;
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  const base = input["baseUrl"];
  if (base !== undefined) {
    if (typeof base !== "string" || !URL.canParse(base) || !/^https?:\/\//iu.test(base))
      bad("baseUrl must be an http(s) URL");
    const url = new URL(base as string);
    if (url.username || url.password || url.search || url.hash)
      bad("baseUrl must have no credentials, query or fragment");
    out["baseUrl"] = url.href.replace(/\/+$/u, "");
  }
  const parent = input["parent"];
  if (parent !== undefined) {
    if (typeof parent !== "string" || (parent !== "" && !idOf(parent)))
      bad("parent must be a Notion page or database link or id");
    out["parent"] = parent === "" ? "" : (idOf(parent as string) ?? "");
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
