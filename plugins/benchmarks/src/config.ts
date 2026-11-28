/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the tools and the panel work at all. */
  readonly enabled: boolean;
  /** A benchmark command of your own, offered as the suite `custom`. */
  readonly command: string;
  /** Commands `hyperfine` times when it is installed, offered as the suite `hyperfine`. */
  readonly hyperfine: readonly string[];
  /** A benchmark this many percent slower than its baseline is a regression (and this much faster, an improvement). */
  readonly thresholdPercent: number;
  /** Seconds a suite may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Benchmarks listed in the table and the chart. */
  readonly maxRows: number;
  /** Baselines kept in the plugin's data folder; the oldest go first. */
  readonly keepBaselines: number;
  /** Chart pictures kept in the plugin's data folder; the oldest go first. */
  readonly keepCharts: number;
  /** Draw the bar chart picture, and its size: width and bar height in pixels. */
  readonly chart: boolean;
  readonly chartWidth: number;
  readonly barHeight: number;
  readonly chartTheme: "dark" | "light";
  /** Bytes of the command's own output returned with a run. */
  readonly outputBytes: number;
  /** Whether a run shows in the host's Jobs tray with its output. */
  readonly hostJobs: boolean;
  /** Folders searched for programs before the usual install folders. */
  readonly path: readonly string[];
}

export const DEFAULTS: Configuration = {
  enabled: true,
  command: "",
  hyperfine: [],
  thresholdPercent: 5,
  timeoutSeconds: 600,
  maxRows: 30,
  keepBaselines: 20,
  keepCharts: 10,
  chart: true,
  chartWidth: 900,
  barHeight: 18,
  chartTheme: "dark",
  outputBytes: 2000,
  hostJobs: true,
  path: [],
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  thresholdPercent: [1, 1000],
  timeoutSeconds: [5, 7200],
  maxRows: [1, 100],
  keepBaselines: [1, 200],
  keepCharts: [1, 100],
  chartWidth: [400, 2400],
  barHeight: [8, 40],
  outputBytes: [0, 8000],
};
const FLAGS = ["enabled", "chart", "hostJobs"] as const;

const fail = (why: string) => new Error(`Invalid benchmarks configuration: ${why}`);

const absolute = (entry: unknown) =>
  typeof entry === "string" &&
  entry.length <= 256 &&
  (entry.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(entry));

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...FLAGS,
    "chartTheme",
    "path",
    "command",
    "hyperfine",
  ];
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
  const theme = input["chartTheme"];
  if (theme !== undefined) {
    if (theme !== "dark" && theme !== "light") throw fail("chartTheme must be dark or light");
    out["chartTheme"] = theme;
  }
  const command = input["command"];
  if (command !== undefined) {
    if (typeof command !== "string" || command.length > 1024 || command.includes("\0"))
      throw fail("command must be text of up to 1024 characters");
    out["command"] = command.trim();
  }
  const targets = input["hyperfine"];
  if (targets !== undefined) {
    if (
      !Array.isArray(targets) ||
      targets.length > 16 ||
      targets.some((one) => typeof one !== "string" || one.trim() === "" || one.length > 512)
    )
      throw fail("hyperfine must be a list of up to 16 commands");
    out["hyperfine"] = targets;
  }
  const path = input["path"];
  if (path !== undefined) {
    if (!Array.isArray(path) || path.length > 32 || !path.every(absolute))
      throw fail("path must be a list of up to 32 absolute folders");
    out["path"] = path;
  }
  return out as unknown as Configuration;
}
