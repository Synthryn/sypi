import { destination, type Destination } from "./destinations.ts";
import { RULES } from "./lint.ts";
import type { Tone } from "./nodes.ts";

export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export const START = ["first", "all", "none"] as const;
type StartOpen = (typeof START)[number];

/** A spec fetched from a URL: the destination (Plugins, Network destinations) the person approved for it. */
export interface Remote {
  readonly name: string;
  readonly url: string;
  readonly destinationId: string;
  readonly destinationRevision: string;
}

/** Package settings (Settings > Plugins tab > Package settings > API specs settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Spec files (relative to the workspace) always listed, found or not by the scan. */
  readonly specs: readonly string[];
  /** Whether the workspace is scanned for spec files. */
  readonly discover: boolean;
  /** Regular expression (case-insensitive) a file name must match to be looked at by the scan. */
  readonly discoverNames: string;
  readonly discoverDepth: number;
  readonly excludeFolders: readonly string[];
  /** Largest spec file read, in bytes. */
  readonly maxSpecBytes: number;
  readonly remotes: readonly Remote[];
  readonly remoteCacheMinutes: number;
  /** Workspace folder a fetched spec is saved in for a moment (the host writes a response to a file). */
  readonly cacheDir: string;
  /** Where requests go when a spec names no server. */
  readonly server: string;
  /** The consented endpoints a request may be sent to (the guided “Connect an HTTP API” setup writes them). */
  readonly destinations: readonly Destination[];
  /** Put placeholders for the spec's credentials ($TOKEN...) in the curl command. */
  readonly curlAuth: boolean;
  readonly curlMultiline: boolean;
  /** Lint rules that are not reported. */
  readonly lintIgnore: readonly string[];
  readonly untagged: string;
  readonly searchLimit: number;
  readonly outputBytes: number;
  readonly descriptionChars: number;
  readonly schemaDepth: number;
  readonly exampleChars: number;
  /** Responses whose example the panel shows. */
  readonly examplesShown: number;
  readonly panelRows: number;
  readonly tryFields: number;
  readonly lintRows: number;
  readonly startOpen: StartOpen;
  readonly openGlyph: string;
  readonly closedGlyph: string;
  readonly deprecatedGlyph: string;
  readonly methodTones: Readonly<Record<string, Tone>>;
  /** Seconds a request sent from the form may take. */
  readonly timeoutSeconds: number;
  /** Characters of a reply's body the panel shows. */
  readonly responseChars: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  specs: [],
  discover: true,
  discoverNames:
    "^(openapi|swagger)([-_.].*)?\\.(json|ya?ml)$|[-_.](openapi|swagger)\\.(json|ya?ml)$",
  discoverDepth: 5,
  excludeFolders: ["node_modules", ".git", "dist", "build", "target", "vendor"],
  maxSpecBytes: 4_000_000,
  remotes: [],
  remoteCacheMinutes: 30,
  cacheDir: ".openapi-cache",
  server: "http://localhost:8080",
  destinations: [],
  curlAuth: true,
  curlMultiline: true,
  lintIgnore: [],
  untagged: "untagged",
  searchLimit: 20,
  outputBytes: 24000,
  descriptionChars: 400,
  schemaDepth: 3,
  exampleChars: 1500,
  examplesShown: 2,
  panelRows: 12,
  tryFields: 10,
  lintRows: 12,
  timeoutSeconds: 30,
  responseChars: 3000,
  startOpen: "first",
  openGlyph: "▾",
  closedGlyph: "▸",
  deprecatedGlyph: "⚠",
  methodTones: {
    GET: "success",
    POST: "info",
    PUT: "warning",
    PATCH: "warning",
    DELETE: "danger",
  },
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  discoverDepth: [0, 10],
  maxSpecBytes: [1000, 20_000_000],
  remoteCacheMinutes: [0, 1440],
  searchLimit: [1, 100],
  outputBytes: [1000, 64000],
  descriptionChars: [0, 4000],
  schemaDepth: [0, 8],
  exampleChars: [100, 8000],
  examplesShown: [0, 6],
  panelRows: [3, 30],
  tryFields: [1, 20],
  lintRows: [1, 40],
  timeoutSeconds: [1, 110],
  responseChars: [200, 12000],
};
const TEXTS = [
  "discoverNames",
  "cacheDir",
  "server",
  "untagged",
  "openGlyph",
  "closedGlyph",
  "deprecatedGlyph",
] as const;
const BOOLEANS = ["enabled", "discover", "curlAuth", "curlMultiline"] as const;
const KNOWN = [
  ...Object.keys(RANGES),
  ...TEXTS,
  ...BOOLEANS,
  "specs",
  "excludeFolders",
  "remotes",
  "lintIgnore",
  "startOpen",
  "methodTones",
  "destinations",
];

const fail = (why: string) => new Error(`Invalid openapi configuration: ${why}`);
const isSingleLine = (value: string) => !/[\p{Cc}]/u.test(value);
const regular = (source: string) => {
  try {
    return new RegExp(source, "iu") instanceof RegExp;
  } catch {
    return false;
  }
};
const folder = (value: unknown): value is string =>
  typeof value === "string" &&
  value !== "" &&
  value.length <= 512 &&
  !value.startsWith("/") &&
  !value.split("/").includes("..") &&
  isSingleLine(value);

function remote(value: unknown): Remote {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw fail("remotes holds objects");
  const item = value as Record<string, unknown>;
  for (const key of Object.keys(item))
    if (!["name", "url", "destinationId", "destinationRevision"].includes(key))
      throw fail(`remotes: unknown ${key}`);
  const field = (key: string, max: number): string => {
    const given = item[key];
    if (typeof given !== "string" || given === "" || given.length > max || !isSingleLine(given))
      throw fail(`remotes: ${key} must be a short line of text`);
    return given;
  };
  const name = field("name", 64);
  if (!/^[\w.-]+$/u.test(name)) throw fail("remotes: name is letters, digits, . _ -");
  const url = field("url", 2048);
  if (!/^https?:\/\//u.test(url)) throw fail("remotes: url must start with http:// or https://");
  return {
    name,
    url,
    destinationId: field("destinationId", 128),
    destinationRevision: field("destinationRevision", 128),
  };
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 1024 || !isSingleLine(given))
      throw fail(`${key} must be one line of at most 1024 characters`);
    out[key] = given;
  }
  for (const key of BOOLEANS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  const specs = input["specs"];
  if (specs !== undefined) {
    if (!Array.isArray(specs) || specs.length > 32 || !specs.every(folder))
      throw fail("specs is a list of up to 32 paths relative to the workspace");
    out["specs"] = specs;
  }
  const excluded = input["excludeFolders"];
  if (excluded !== undefined) {
    if (!Array.isArray(excluded) || excluded.length > 64 || !excluded.every(folder))
      throw fail("excludeFolders is a list of up to 64 folder names");
    out["excludeFolders"] = excluded;
  }
  const remotes = input["remotes"];
  if (remotes !== undefined) {
    if (!Array.isArray(remotes) || remotes.length > 16) throw fail("remotes is a list of up to 16");
    const list = remotes.map(remote);
    if (new Set(list.map((item) => item.name)).size !== list.length)
      throw fail("remotes: names must be unique");
    out["remotes"] = list;
  }
  const ignored = input["lintIgnore"];
  if (ignored !== undefined) {
    if (
      !Array.isArray(ignored) ||
      !ignored.every((rule) => (RULES as readonly unknown[]).includes(rule))
    )
      throw fail(`lintIgnore names rules: ${RULES.join(", ")}`);
    out["lintIgnore"] = ignored;
  }
  const start = input["startOpen"];
  if (start !== undefined) {
    const chosen = START.find((name) => name === start);
    if (chosen === undefined) throw fail(`startOpen is one of ${START.join(", ")}`);
    out["startOpen"] = chosen;
  }
  const tones = input["methodTones"];
  if (tones !== undefined) {
    if (typeof tones !== "object" || tones === null || Array.isArray(tones))
      throw fail("methodTones must be an object");
    const merged: Record<string, Tone> = { ...DEFAULTS.methodTones };
    for (const [method, tone] of Object.entries(tones)) {
      if (!/^[A-Z]{3,7}$/u.test(method))
        throw fail("methodTones names methods in capitals (GET...)");
      const chosen = TONES.find((name) => name === tone);
      if (chosen === undefined) throw fail(`methodTones.${method} is one of ${TONES.join(", ")}`);
      merged[method] = chosen;
    }
    out["methodTones"] = merged;
  }
  const listed = input["destinations"];
  if (listed !== undefined) {
    if (!Array.isArray(listed) || listed.length > 32)
      throw fail("destinations is a list of up to 32");
    out["destinations"] = listed.map(destination);
  }
  const config = out;
  if (!regular(config.discoverNames))
    throw fail("discoverNames must be a valid regular expression");
  if (!folder(config.cacheDir)) throw fail("cacheDir must be a folder relative to the workspace");
  if (!/^https?:\/\//u.test(config.server))
    throw fail("server must start with http:// or https://");
  return config;
}
