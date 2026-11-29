import { isPluginHostId } from "sypi/sdk/host";

export const CATEGORIES = [
  "files",
  "dev",
  "data",
  "web",
  "cloud",
  "productivity",
  "ai",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** A consented endpoint: the folder prefix (or exact URL) a GET may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: string;
  readonly url: string;
}

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is listed. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** Base URLs of registries that serve `v0.1/servers` (the official MCP registry API). */
  readonly registries: readonly string[];
  /** Whether the registries are asked at all; off leaves the bundled curated list. */
  readonly useRegistry: boolean;
  /** The categories the panel offers and the tool searches. */
  readonly categories: readonly Category[];
  /** Whether servers the registry could not vouch for are listed. */
  readonly showUnverified: boolean;
  /** Cards the panel lists. */
  readonly resultsShown: number;
  /** Seconds one registry request may take. */
  readonly timeoutSeconds: number;
  /** The workspace JSON file an install writes (`mcpServers`); Profiles → Find other tools reads `.mcp.json`. */
  readonly configPath: string;
}

export const OFFICIAL_REGISTRY = "https://registry.modelcontextprotocol.io/";
export const SETUP =
  "The registry is not connected, so only the bundled list is shown. Run the palette action " +
  `“Connect an HTTP API” for ${OFFICIAL_REGISTRY}, or list a consented GET destination under "destinations" in the package settings.`;

const DEFAULTS: Omit<Configuration, "destinations"> = {
  registries: [OFFICIAL_REGISTRY],
  useRegistry: true,
  categories: CATEGORIES,
  showUnverified: false,
  resultsShown: 8,
  timeoutSeconds: 20,
  configPath: ".mcp.json",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  resultsShown: [1, 20],
  timeoutSeconds: [1, 110],
};
const KNOWN = [
  "destinations",
  "registries",
  "useRegistry",
  "categories",
  "showUnverified",
  "configPath",
  ...Object.keys(RANGES),
];

const bad = (what: string): never => {
  throw new Error(`Invalid mcp-market configuration: ${what}`);
};

/** The settings object, or the defaults with no destinations while no registry is connected. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return { ...DEFAULTS, destinations: [] };
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of ["useRegistry", "showUnverified"]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") bad(`${key} must be true or false`);
    out[key] = given;
  }
  const categories = input["categories"];
  if (categories !== undefined) {
    if (
      !Array.isArray(categories) ||
      categories.length === 0 ||
      categories.some((one) => !CATEGORIES.includes(one as Category))
    )
      bad(`categories must be a non-empty list of: ${CATEGORIES.join(", ")}`);
    out["categories"] = CATEGORIES.filter((one) => (categories as unknown[]).includes(one));
  }
  const registries = input["registries"];
  if (registries !== undefined) {
    if (
      !Array.isArray(registries) ||
      registries.length > 8 ||
      registries.some((one) => typeof one !== "string" || !/^https?:\/\/[^?#\s]+$/iu.test(one))
    )
      bad("registries must be a list of at most 8 http(s) addresses without a query");
    out["registries"] = (registries as string[]).map((one) => `${one.replace(/\/+$/u, "")}/`);
  }
  const path = input["configPath"];
  if (path !== undefined) {
    if (
      typeof path !== "string" ||
      path.length > 300 ||
      /\p{Cc}/u.test(path) ||
      path.startsWith("/") ||
      path.split(/[\\/]/u).includes("..") ||
      !path.trim()
    )
      bad("configPath must be a path inside the workspace");
    out["configPath"] = (path as string).trim();
  }
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 64) bad("destinations must be a list");
  const destinations = (listed as unknown[]).map((entry): Destination => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return bad("a destination must be an object");
    const { destinationId, destinationRevision, method, url } = entry as Record<string, unknown>;
    if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
      return bad("a destination needs destinationId and destinationRevision");
    if (typeof method !== "string") return bad("a destination needs a method");
    if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
      return bad("a destination url must be an http(s) URL");
    return { destinationId, destinationRevision, method, url };
  });
  return { ...(out as unknown as Omit<Configuration, "destinations">), destinations };
}
