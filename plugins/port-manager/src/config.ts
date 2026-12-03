type ToolChoice = "auto" | "lsof" | "ss" | "netstat";

/** Package settings (Settings > Plugins tab > Package settings > Port manager settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** The command that lists the ports; auto takes ss, netstat, then lsof on Linux and lsof elsewhere. */
  readonly tool: ToolChoice;
  /** Absolute folders searched for the command before the usual system folders. */
  readonly path: readonly string[];
  readonly showUdp: boolean;
  /** List only the ports of processes started from the workspace. */
  readonly onlyWorkspace: boolean;
  readonly workspaceFirst: boolean;
  /** A process whose command line names a workspace path counts as started from it, as well as one running in it. */
  readonly matchCommand: boolean;
  readonly rowsShown: number;
  readonly cellWidth: number;
  readonly toolRows: number;
  readonly started: "time" | "age";
  readonly timeoutSeconds: number;
  readonly urlScheme: "http" | "https";
  readonly urlHost: string;
  /** A program that opens a URL (given as its only argument); empty uses open or xdg-open. */
  readonly openCommand: string;
  readonly confirmPanelActions: boolean;
  /** After a SIGTERM that was ignored for killGraceSeconds, send SIGKILL. */
  readonly escalateToKill: boolean;
  readonly killGraceSeconds: number;
  readonly workspaceMark: string;
  readonly emptyText: string;
  readonly filterLabel: string;
  readonly refreshLabel: string;
  readonly allLabel: string;
  readonly workspaceLabel: string;
  readonly openLabel: string;
  readonly copyLabel: string;
  readonly stopLabel: string;
  readonly forceLabel: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly previousLabel: string;
  readonly nextLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  tool: "auto",
  path: [],
  showUdp: true,
  onlyWorkspace: false,
  workspaceFirst: true,
  matchCommand: true,
  rowsShown: 15,
  cellWidth: 60,
  toolRows: 100,
  started: "time",
  timeoutSeconds: 10,
  urlScheme: "http",
  urlHost: "localhost",
  openCommand: "",
  confirmPanelActions: true,
  escalateToKill: false,
  killGraceSeconds: 3,
  workspaceMark: "●",
  emptyText: "Nothing is listening.",
  filterLabel: "Filter ports",
  refreshLabel: "Refresh",
  allLabel: "Show all ports",
  workspaceLabel: "Only this workspace",
  openLabel: "Open in browser",
  copyLabel: "Copy URL",
  stopLabel: "Stop",
  forceLabel: "Force kill",
  confirmLabel: "Confirm",
  cancelLabel: "Cancel",
  previousLabel: "Previous",
  nextLabel: "Next",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  rowsShown: [3, 64],
  cellWidth: [10, 200],
  toolRows: [5, 200],
  timeoutSeconds: [1, 60],
  killGraceSeconds: [1, 30],
};
const FLAGS = [
  "enabled",
  "showUdp",
  "onlyWorkspace",
  "workspaceFirst",
  "matchCommand",
  "confirmPanelActions",
  "escalateToKill",
] as const;
const ENUMS = {
  tool: ["auto", "lsof", "ss", "netstat"],
  started: ["time", "age"],
  urlScheme: ["http", "https"],
} as const;
/** Setting to its longest text; the mark and the empty text may be empty. */
const TEXTS = {
  workspaceMark: 8,
  emptyText: 120,
  openCommand: 200,
  urlHost: 64,
  filterLabel: 40,
  refreshLabel: 32,
  allLabel: 32,
  workspaceLabel: 32,
  openLabel: 32,
  copyLabel: 32,
  stopLabel: 32,
  forceLabel: 32,
  confirmLabel: 32,
  cancelLabel: 32,
  previousLabel: 32,
  nextLabel: 32,
} as const satisfies Partial<Record<keyof Configuration, number>>;
const EMPTY_OK = ["workspaceMark", "emptyText", "openCommand"];
const HOST = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])$/u;

const fail = (why: string) => new Error(`Invalid port-manager configuration: ${why}`);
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
    ...Object.keys(ENUMS),
    ...Object.keys(TEXTS),
    ...FLAGS,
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
  if (input["tool"] !== undefined) out.tool = choose(ENUMS.tool, "tool", input["tool"]);
  if (input["started"] !== undefined)
    out.started = choose(ENUMS.started, "started", input["started"]);
  if (input["urlScheme"] !== undefined)
    out.urlScheme = choose(ENUMS.urlScheme, "urlScheme", input["urlScheme"]);
  for (const [key, max] of Object.entries(TEXTS) as [keyof typeof TEXTS, number][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      typeof given !== "string" ||
      given.length > max ||
      (given === "" && !EMPTY_OK.includes(key))
    )
      throw fail(`${key} must be text of up to ${max} characters`);
    out[key] = given;
  }
  const { urlHost, path } = input;
  if (typeof urlHost === "string" && !HOST.test(urlHost))
    throw fail("urlHost must be a host name or address");
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 16 ||
      path.some((dir) => typeof dir !== "string" || !dir.startsWith("/") || dir.length > 200)
    )
      throw fail("path must be a list of up to 16 absolute folders");
    out["path"] = path;
  }
  return out;
}
