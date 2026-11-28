import { isPluginHostId } from "sypi/sdk/host";

export const SOURCES = ["auto", "local", "registry"] as const;
export type Source = (typeof SOURCES)[number];

/** A consented endpoint: the folder prefix (or exact URL) a GET may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: string;
  readonly url: string;
}

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown and kept. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** Where each registry is: the public ones, or a mirror (npm metadata, npm files, docs.rs, PyPI JSON, pkg.go.dev). */
  readonly registries: Registries;
  /** Where documentation comes from: local files first and the registries only when they have none (auto), only local, only registries. */
  readonly source: Source;
  /** Characters of a section one `docs.read` returns. */
  readonly readChars: number;
  /** Sections a search lists. */
  readonly searchResults: number;
  /** Characters of the text shown around a match. */
  readonly snippetChars: number;
  /** Sections listed in an outline and in the panel. */
  readonly sectionsShown: number;
  /** Lines of a section the panel shows. */
  readonly panelLines: number;
  /** Workspace dependencies listed in a resolve result and in the panel. */
  readonly depsShown: number;
  /** How many folders deep manifests are looked for (0 is the workspace folder only). */
  readonly manifestDepth: number;
  /** Whether type declarations, crate and package docs in source count as documentation besides the README. */
  readonly includeTypes: boolean;
  /** Bytes read from one local file. */
  readonly localFileBytes: number;
  /** Bytes the registry cache may hold in the data folder. */
  readonly cacheMaxBytes: number;
  /** Cached registry answers kept. */
  readonly cacheMaxEntries: number;
  /** Hours a cached registry answer is used before it is fetched again. */
  readonly cacheTtlHours: number;
  /** Seconds one registry request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "No registry is connected. Run the palette action “Connect an HTTP API” once per registry " +
  "(https://registry.npmjs.org/, https://cdn.jsdelivr.net/npm/, https://docs.rs/, https://pypi.org/pypi/, " +
  'https://pkg.go.dev/), or list consented GET destinations under "destinations" in the package settings. ' +
  "Local sources (node_modules, site-packages, the cargo and Go module caches) need none.";

export const REGISTRY_KEYS = ["npm", "files", "docsrs", "pypi", "go"] as const;
export type Registries = Readonly<Record<(typeof REGISTRY_KEYS)[number], string>>;
/** The public registries; a person may point each at a mirror. */
export const DEFAULT_REGISTRIES: Registries = {
  npm: "https://registry.npmjs.org/",
  files: "https://cdn.jsdelivr.net/npm/",
  docsrs: "https://docs.rs/",
  pypi: "https://pypi.org/pypi/",
  go: "https://pkg.go.dev/",
};

const DEFAULTS: Omit<Configuration, "destinations"> = {
  source: "auto",
  registries: DEFAULT_REGISTRIES,
  readChars: 6000,
  searchResults: 6,
  snippetChars: 160,
  sectionsShown: 30,
  panelLines: 40,
  depsShown: 30,
  manifestDepth: 2,
  includeTypes: true,
  localFileBytes: 262_144,
  cacheMaxBytes: 2_097_152,
  cacheMaxEntries: 200,
  cacheTtlHours: 168,
  timeoutSeconds: 20,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  readChars: [500, 12000],
  searchResults: [1, 20],
  snippetChars: [40, 400],
  sectionsShown: [5, 100],
  panelLines: [5, 200],
  depsShown: [5, 100],
  manifestDepth: [0, 4],
  localFileBytes: [4096, 1_048_576],
  cacheMaxBytes: [65_536, 67_108_864],
  cacheMaxEntries: [1, 2000],
  cacheTtlHours: [1, 8760],
  timeoutSeconds: [1, 110],
};
const KNOWN = ["destinations", "source", "includeTypes", "registries", ...Object.keys(RANGES)];

const bad = (what: string): never => {
  throw new Error(`Invalid docs-lookup configuration: ${what}`);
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
  if (input["includeTypes"] !== undefined) {
    if (typeof input["includeTypes"] !== "boolean") bad("includeTypes must be true or false");
    out["includeTypes"] = input["includeTypes"];
  }
  if (input["source"] !== undefined) {
    if (!SOURCES.some((known) => known === input["source"]))
      bad(`source must be ${SOURCES.join(", ")}`);
    out["source"] = input["source"];
  }
  const mirrors = input["registries"];
  if (mirrors !== undefined) {
    if (!mirrors || typeof mirrors !== "object" || Array.isArray(mirrors))
      return bad("registries must be an object");
    const registries: Record<string, string> = { ...DEFAULT_REGISTRIES };
    for (const [key, address] of Object.entries(mirrors)) {
      if (!REGISTRY_KEYS.some((known) => known === key))
        bad(`registries.${key} is unknown (${REGISTRY_KEYS.join(", ")})`);
      if (typeof address !== "string" || !/^https?:\/\/[^?#\s]+$/iu.test(address))
        bad(`registries.${key} must be an http(s) address without a query`);
      registries[key] = `${(address as string).replace(/\/+$/u, "")}/`;
    }
    out["registries"] = registries;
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
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
