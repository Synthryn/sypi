/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the tools and the panel work at all. */
  readonly enabled: boolean;
  /** Functions in the top table. */
  readonly topFunctions: number;
  /** Depth and line count of the call tree, and the smallest frame it shows in tenths of a percent. */
  readonly treeDepth: number;
  readonly treeLines: number;
  readonly treeMinTenths: number;
  /** Seconds a profiled command may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Seconds the macOS `sample` tool watches a command. */
  readonly sampleSeconds: number;
  /** Microseconds between samples of a Node CPU profile. */
  readonly intervalUs: number;
  /** Keep `(idle)` time of a Node CPU profile, and waiting threads of a `sample` report, in the totals. */
  readonly includeIdle: boolean;
  /** Draw the flame graph picture, and its size: width, row height and the narrowest box, in pixels. */
  readonly flame: boolean;
  readonly flameWidth: number;
  readonly flameRowHeight: number;
  readonly flameMinBox: number;
  readonly flameTheme: "dark" | "light";
  /** Profile runs kept in the plugin's data folder; the oldest go first. */
  readonly keepRuns: number;
  /** Largest profile file read, in megabytes. */
  readonly maxFileMegabytes: number;
  /** Bytes of the command's own output returned with a run. */
  readonly outputBytes: number;
  /** Whether a run shows in the host's Jobs tray with its output. */
  readonly hostJobs: boolean;
  /** Folders searched for programs (node, py-spy, perf, go) before the usual install folders. */
  readonly path: readonly string[];
}

export const DEFAULTS: Configuration = {
  enabled: true,
  topFunctions: 15,
  treeDepth: 12,
  treeLines: 40,
  treeMinTenths: 10,
  timeoutSeconds: 120,
  sampleSeconds: 10,
  intervalUs: 1000,
  includeIdle: false,
  flame: true,
  flameWidth: 1400,
  flameRowHeight: 18,
  flameMinBox: 2,
  flameTheme: "dark",
  keepRuns: 10,
  maxFileMegabytes: 64,
  outputBytes: 2000,
  hostJobs: true,
  path: [],
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  topFunctions: [1, 50],
  treeDepth: [1, 40],
  treeLines: [5, 200],
  treeMinTenths: [0, 1000],
  timeoutSeconds: [5, 3600],
  sampleSeconds: [1, 60],
  intervalUs: [100, 10000],
  flameWidth: [400, 4000],
  flameRowHeight: [10, 40],
  flameMinBox: [1, 20],
  keepRuns: [1, 100],
  maxFileMegabytes: [1, 512],
  outputBytes: [0, 8000],
};
const FLAGS = ["enabled", "includeIdle", "flame", "hostJobs"] as const;

const fail = (why: string) => new Error(`Invalid profiler configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [...Object.keys(RANGES), ...FLAGS, "flameTheme", "path"];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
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
  const theme = input["flameTheme"];
  if (theme !== undefined) {
    if (theme !== "dark" && theme !== "light") throw fail("flameTheme must be dark or light");
    out["flameTheme"] = theme;
  }
  const path = input["path"];
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 32 ||
      path.some(
        (entry) =>
          typeof entry !== "string" ||
          entry.length > 256 ||
          (!entry.startsWith("/") && !/^[A-Za-z]:[\\/]/u.test(entry)),
      )
    )
      throw fail("path must be a list of up to 32 absolute folders");
    out["path"] = path;
  }
  return out as unknown as Configuration;
}
