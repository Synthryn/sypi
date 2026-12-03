const EXAMPLES = ["spec", "schema"] as const;
type ExamplesFrom = (typeof EXAMPLES)[number];

/** Package settings (Settings > Plugins tab > Package settings > API mock settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Whether the model may start the server, stop it and read the request log. */
  readonly modelTool: boolean;
  /** The spec file (relative to the workspace) served; empty serves the first one the scan finds. */
  readonly spec: string;
  /** Regular expression (case-insensitive) a file name must match to be looked at by the scan. */
  readonly discoverNames: string;
  readonly discoverDepth: number;
  readonly excludeFolders: readonly string[];
  readonly maxSpecBytes: number;
  /** Address the server listens on; only this machine by default. */
  readonly host: string;
  /** 0 lets the system choose a free port. */
  readonly port: number;
  /** Mount the routes under the path of the spec's first server (`/v1`). */
  readonly useServerPath: boolean;
  /** `spec`: the spec's examples first, a value made from the schema when there is none. `schema`: always made. */
  readonly examples: ExamplesFrom;
  /** Starting point of every generated value and of the latency and error draws. */
  readonly seed: number;
  /** Items in a generated array. */
  readonly arrayItems: number;
  readonly latencyMs: number;
  /** Up to this much is added to the latency, drawn per request. */
  readonly jitterMs: number;
  /** Percent of requests answered with `errorStatus` instead of the route's response. */
  readonly errorRate: number;
  readonly errorStatus: number;
  /** Answer cross-origin requests: the preflight and an allow-origin header. */
  readonly cors: boolean;
  /** Workspace file of per-route overrides; read again whenever it changes. */
  readonly overridesFile: string;
  /** Requests kept in the log. */
  readonly logKeep: number;
  /** Bytes of a request or response body kept in the log. */
  readonly bodyBytes: number;
  readonly panelRows: number;
  readonly bodyChars: number;
  /** Show the server in the host's Jobs tray with its request lines. */
  readonly hostJobs: boolean;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  modelTool: true,
  spec: "",
  discoverNames:
    "^(openapi|swagger)([-_.].*)?\\.(json|ya?ml)$|[-_.](openapi|swagger)\\.(json|ya?ml)$",
  discoverDepth: 4,
  excludeFolders: ["node_modules", ".git", "dist", "build", "target", "vendor"],
  maxSpecBytes: 4_000_000,
  host: "127.0.0.1",
  port: 0,
  useServerPath: true,
  examples: "spec",
  seed: 1,
  arrayItems: 2,
  latencyMs: 0,
  jitterMs: 0,
  errorRate: 0,
  errorStatus: 500,
  cors: false,
  overridesFile: ".sypi/api-mock.json",
  logKeep: 200,
  bodyBytes: 4000,
  panelRows: 15,
  bodyChars: 1500,
  hostJobs: true,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  discoverDepth: [0, 10],
  maxSpecBytes: [1000, 20_000_000],
  port: [0, 65535],
  seed: [0, 2_147_483_647],
  arrayItems: [1, 10],
  latencyMs: [0, 60_000],
  jitterMs: [0, 60_000],
  errorRate: [0, 100],
  errorStatus: [400, 599],
  logKeep: [10, 2000],
  bodyBytes: [200, 20_000],
  panelRows: [3, 32],
  bodyChars: [100, 6000],
};
const FLAGS = ["enabled", "modelTool", "useServerPath", "cors", "hostJobs"] as const;
const TEXTS = ["spec", "discoverNames", "host", "overridesFile"] as const;

const fail = (why: string) => new Error(`Invalid api-mock configuration: ${why}`);
const isSingleLine = (value: string) => !/[\p{Cc}]/u.test(value);
/** A path that stays inside the workspace: relative, no `..`, one line. */
export const relativePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value !== "" &&
  value.length <= 512 &&
  !value.startsWith("/") &&
  !value.split("/").includes("..") &&
  isSingleLine(value);
const HOST = /^(?:[A-Za-z0-9.-]{1,253}|\[?[0-9A-Fa-f:]{2,45}\]?)$/u;

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...FLAGS,
    ...TEXTS,
    "excludeFolders",
    "examples",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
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
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 1024 || !isSingleLine(given))
      throw fail(`${key} must be one line of at most 1024 characters`);
    out[key] = given.trim();
  }
  const excluded = input["excludeFolders"];
  if (excluded !== undefined) {
    if (!Array.isArray(excluded) || excluded.length > 64 || !excluded.every(relativePath))
      throw fail("excludeFolders is a list of up to 64 folder names");
    out["excludeFolders"] = excluded;
  }
  const from = input["examples"];
  if (from !== undefined) {
    const chosen = EXAMPLES.find((name) => name === from);
    if (chosen === undefined) throw fail(`examples is one of ${EXAMPLES.join(", ")}`);
    out["examples"] = chosen;
  }
  const config = out;
  try {
    RegExp(config.discoverNames, "iu");
  } catch {
    throw fail("discoverNames must be a valid regular expression");
  }
  if (config.spec !== "" && !relativePath(config.spec))
    throw fail("spec must be a path relative to the workspace");
  if (!relativePath(config.overridesFile))
    throw fail("overridesFile must be a path relative to the workspace");
  if (!HOST.test(config.host)) throw fail("host must be an address or a name");
  return config;
}
