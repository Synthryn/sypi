import { isSingleLine } from "./cli.ts";

const RUNTIMES = ["auto", "docker", "podman", "nerdctl"] as const;
export type RuntimeChoice = (typeof RUNTIMES)[number];
export const TONES = ["info", "warning", "danger"] as const;
type UnhealthyTone = (typeof TONES)[number];

/** Package settings (Settings > Plugins tab > Package settings > Containers settings); every field is optional. */
export interface Configuration {
  /** Whether the tools, the panel and the status segment work at all. */
  readonly enabled: boolean;
  /** Which command line client is used; auto takes the first of docker, podman, nerdctl found. */
  readonly runtime: RuntimeChoice;
  /** The engine to talk to (docker context, podman connection, nerdctl namespace); empty is the client's default. */
  readonly context: string;
  /** Folders searched for the client before the usual install folders. */
  readonly path: readonly string[];
  /** The compose file, relative to the workspace; empty looks for compose.yaml and docker-compose.yml. */
  readonly composeFile: string;
  /** Rows a list result holds. */
  readonly listLimit: number;
  /** Log lines read when a call does not say. */
  readonly logTail: number;
  /** Bytes of command output kept; the end is kept. */
  readonly outputBytes: number;
  /** Seconds a read-only call may take. */
  readonly timeoutSeconds: number;
  /** Seconds a changing call (start, stop, up, build...) may take. */
  readonly actionTimeoutSeconds: number;
  /** Whether inspect shows the values of environment variables (often secrets). */
  readonly showEnv: boolean;
  /** Whether followed logs and their output are listed in the host's Jobs tray. */
  readonly hostJobs: boolean;
  /** Seconds a followed log keeps running before it ends. */
  readonly followSeconds: number;
  /** Seconds a follow call waits for the first lines before it returns. */
  readonly followPreviewSeconds: number;
  /** Followed logs running at once. */
  readonly maxFollowing: number;
  /** Rows of a table the panel draws. */
  readonly panelRows: number;
  /** Log lines the panel shows for the chosen container. */
  readonly panelLogLines: number;
  /** Whether the panel's change buttons first show the exact command and wait for Confirm. */
  readonly confirmPanelActions: boolean;
  /** Whether stopped containers are listed when a call does not say. */
  readonly showStopped: boolean;
  /** Whether the status line shows how many containers run. */
  readonly statusSegment: boolean;
  /** Seconds between status checks (they ride on model requests and panel use). */
  readonly statusPollSeconds: number;
  /** The status text; {running}, {total} and {unhealthy} are replaced. */
  readonly statusFormat: string;
  /** The status text while a container is unhealthy. */
  readonly unhealthyFormat: string;
  /** The status segment's tone while a container is unhealthy. */
  readonly unhealthyTone: UnhealthyTone;
  readonly runningGlyph: string;
  readonly stoppedGlyph: string;
  readonly unhealthyGlyph: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  runtime: "auto",
  context: "",
  path: [],
  composeFile: "",
  listLimit: 50,
  logTail: 100,
  outputBytes: 24000,
  timeoutSeconds: 30,
  actionTimeoutSeconds: 300,
  showEnv: false,
  hostJobs: true,
  followSeconds: 600,
  followPreviewSeconds: 2,
  maxFollowing: 4,
  panelRows: 20,
  panelLogLines: 12,
  confirmPanelActions: true,
  showStopped: true,
  statusSegment: false,
  statusPollSeconds: 15,
  statusFormat: "{running} running",
  unhealthyFormat: "{running} running · {unhealthy} unhealthy",
  unhealthyTone: "danger",
  runningGlyph: "●",
  stoppedGlyph: "○",
  unhealthyGlyph: "⚠",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  listLimit: [1, 200],
  logTail: [1, 5000],
  outputBytes: [1000, 64000],
  timeoutSeconds: [1, 600],
  actionTimeoutSeconds: [1, 3600],
  followSeconds: [10, 3600],
  followPreviewSeconds: [0, 30],
  maxFollowing: [1, 16],
  panelRows: [1, 60],
  panelLogLines: [1, 60],
  statusPollSeconds: [5, 600],
};
const FLAGS = [
  "enabled",
  "showEnv",
  "hostJobs",
  "confirmPanelActions",
  "showStopped",
  "statusSegment",
] as const;
/** Free text settings and the longest each may be. */
const TEXTS = {
  context: 64,
  composeFile: 200,
  statusFormat: 80,
  unhealthyFormat: 80,
  runningGlyph: 4,
  stoppedGlyph: 4,
  unhealthyGlyph: 4,
} as const satisfies Partial<Record<keyof Configuration, number>>;

const fail = (why: string) => new Error(`Invalid containers configuration: ${why}`);
const choose = <T extends string>(allowed: readonly T[], key: string, given: unknown): T => {
  const chosen = allowed.find((name) => name === given);
  if (chosen === undefined) throw fail(`${key} must be one of ${allowed.join(", ")}`);
  return chosen;
};

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    "runtime",
    "unhealthyTone",
    "path",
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
  for (const [key, max] of Object.entries(TEXTS) as [keyof typeof TEXTS, number][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > max || !isSingleLine(given))
      throw fail(`${key} must be one line of up to ${max} characters`);
    out[key] = given;
  }
  if (out.context !== "" && !/^[\w.@:/-]+$/u.test(out.context))
    throw fail("context may hold letters, digits and . _ @ : / -");
  if (out.context.startsWith("-")) throw fail("context must not start with -");
  if (input["runtime"] !== undefined) out.runtime = choose(RUNTIMES, "runtime", input["runtime"]);
  if (input["unhealthyTone"] !== undefined)
    out.unhealthyTone = choose(TONES, "unhealthyTone", input["unhealthyTone"]);
  const path = input["path"];
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 32 ||
      path.some((item) => typeof item !== "string" || !/^(\/|[A-Za-z]:[\\/])/u.test(item))
    )
      throw fail("path must be a list of up to 32 absolute folders");
    out["path"] = path;
  }
  return out;
}
