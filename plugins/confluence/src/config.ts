import { isPluginHostId } from "@synthryn/sypi/sdk/host";
import { SPACE_KEY } from "./models.ts";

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
  /** The Confluence Cloud site root (`https://name.atlassian.net`), no trailing slash and no `/wiki`. */
  readonly site: string;
  /** Rows a search or a space list returns when the call gives no limit. */
  readonly limit: number;
  /** Characters of a page's Markdown one tool result holds. */
  readonly readChars: number;
  /** Space key a new page goes in, and a search is narrowed to, when a call names none; empty means every space. */
  readonly space: string;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "Confluence is not connected. Run the palette action “Connect an HTTP API” with your Confluence Cloud address " +
  "(https://your-site.atlassian.net) and the `basic` scheme: type your Atlassian email and an API token " +
  "(id.atlassian.com > Security > API tokens) separately; the host sends them as Basic authentication. " +
  'Or list consented GET, POST and PUT destinations under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations" | "site"> = {
  limit: 10,
  readChars: 12000,
  space: "",
  timeoutSeconds: 30,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 25],
  readChars: [200, 12000],
  timeoutSeconds: [1, 110],
};
const KNOWN = ["destinations", "site", "space", ...Object.keys(RANGES)];

const bad = (what: string): never => {
  throw new Error(`Invalid Confluence configuration: ${what}`);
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

/** The site root of an address: no credentials, query or fragment, and not the `/wiki` folder below it. */
const siteUrl = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !URL.canParse(value) || !/^https?:\/\//iu.test(value))
    bad(`${what} must be an http(s) URL`);
  const url = new URL(String(value));
  if (url.username || url.password || url.search || url.hash)
    bad(`${what} must have no credentials, query or fragment`);
  return url.href.replace(/\/+$/u, "").replace(/\/wiki$/u, "");
};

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
  // Without a site the setup's address is the site: the shortest GET destination.
  const site =
    input["site"] !== undefined
      ? siteUrl(input["site"], "site")
      : siteUrl(
          destinations
            .filter((entry) => entry.method === "GET")
            .toSorted((a, b) => a.url.length - b.url.length)[0]?.url ?? destinations[0]?.url,
          "a destination url",
        );
  const space = input["space"];
  if (space !== undefined) {
    if (typeof space !== "string" || (space !== "" && !SPACE_KEY.test(space)))
      bad("space must be a space key such as ENG");
    out["space"] = space;
  }
  return { ...(out as Omit<Configuration, "destinations" | "site">), destinations, site };
}
