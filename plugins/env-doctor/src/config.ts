import { parseWant } from "./version.ts";

export const VIEWS = ["issues", "all"] as const;
export const PLATFORMS = ["auto", "macos", "linux", "windows"] as const;
export const MANAGERS = [
  "auto",
  "mise",
  "asdf",
  "volta",
  "fnm",
  "nvm",
  "pyenv",
  "rustup",
  "sdkman",
  "corepack",
  "brew",
  "apt",
  "winget",
] as const;
export type View = (typeof VIEWS)[number];
export type Platform = (typeof PLATFORMS)[number];
export type Manager = (typeof MANAGERS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Check once when a session sends its first message, and say so when something is off. */
  readonly checkOnStart: boolean;
  /** Extra command-line tools every contributor needs: `jq`, `kubectl >=1.29`, `terraform ~1.5`. */
  readonly tools: readonly string[];
  /** How to ask a tool listed in `tools` for its version: `name=flag`; the default flag is `--version`. */
  readonly versionFlags: readonly string[];
  /** Groups (node, package-manager, python, rust, go, java, docker) or tool names never checked. */
  readonly skip: readonly string[];
  /** Folders searched for programs before the usual places. */
  readonly path: readonly string[];
  /** Also ask the container engine whether its daemon answers. */
  readonly dockerDaemon: boolean;
  /** Compare package-manager lockfiles with each other and with `packageManager`. */
  readonly checkLockfiles: boolean;
  /** Seconds one version probe may take. */
  readonly timeoutSeconds: number;
  /** Seconds a finished check is reused; Recheck and a changed setting check again at once. */
  readonly scanSeconds: number;
  /** The system the install commands are written for. */
  readonly platform: Platform;
  /** The version manager whose commands come first. */
  readonly manager: Manager;
  readonly hintsShown: number;
  readonly view: View;
  readonly rowsShown: number;
  readonly problemsShown: number;
  readonly toolRows: number;
  readonly copyLabel: string;
  readonly askLabel: string;
  readonly askIntro: string;
  readonly rescanLabel: string;
  /** The first-message notice; `{count}` is the number of problems. */
  readonly startNotice: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  checkOnStart: false,
  tools: [],
  versionFlags: [],
  skip: [],
  path: [],
  dockerDaemon: true,
  checkLockfiles: true,
  timeoutSeconds: 5,
  scanSeconds: 30,
  platform: "auto",
  manager: "auto",
  hintsShown: 3,
  view: "issues",
  rowsShown: 30,
  problemsShown: 8,
  toolRows: 50,
  copyLabel: "Copy",
  askLabel: "Ask the agent to fix",
  askIntro: "My development environment does not match what this project asks for. Please fix it.",
  rescanLabel: "Recheck",
  startNotice: "{count} toolchain problem(s) in this project. Run /doctor for the details.",
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  timeoutSeconds: [1, 60],
  scanSeconds: [0, 600],
  hintsShown: [1, 6],
  rowsShown: [3, 100],
  problemsShown: [1, 16],
  toolRows: [5, 100],
};
const FLAGS = ["enabled", "checkOnStart", "dockerDaemon", "checkLockfiles"] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = {
  view: VIEWS,
  platform: PLATFORMS,
  manager: MANAGERS,
};
/** Setting to its longest text. */
const TEXTS: Readonly<Record<string, number>> = {
  copyLabel: 32,
  askLabel: 48,
  askIntro: 400,
  rescanLabel: 32,
  startNotice: 200,
};
const LISTS = ["tools", "versionFlags", "skip", "path"] as const;

const fail = (why: string) => new Error(`Invalid env-doctor configuration: ${why}`);

/** A tool entry: `name` or `name <version range>`. */
export const TOOL = /^([A-Za-z0-9][A-Za-z0-9._+-]{0,63})(?:\s+(\S.{0,99}))?$/u;
const FLAG = /^([A-Za-z0-9][A-Za-z0-9._+-]{0,63})=(-{0,2}[A-Za-z0-9][\w-]{0,23})$/u;

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...Object.keys(CHOICES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    ...LISTS,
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
  for (const [key, options] of Object.entries(CHOICES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !options.includes(given))
      throw fail(`${key} must be one of ${options.join(", ")}`);
    out[key] = given;
  }
  for (const [key, max] of Object.entries(TEXTS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given === "" || given.length > max)
      throw fail(`${key} must be text of 1 to ${max} characters`);
    out[key] = given;
  }
  for (const key of LISTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      !Array.isArray(given) ||
      given.length > 32 ||
      given.some((item) => typeof item !== "string" || item === "" || item.length > 200)
    )
      throw fail(`${key} must be a list of up to 32 short strings`);
    out[key] = given;
  }
  const config = out as unknown as Configuration;
  for (const entry of config.tools) {
    const match = TOOL.exec(entry);
    if (!match)
      throw fail(`tools entry "${entry}" must be a program name, then an optional version`);
    if (match[2] !== undefined && parseWant(match[2]) === undefined)
      throw fail(`tools entry "${entry}": cannot read the version requirement "${match[2]}"`);
  }
  for (const entry of config.versionFlags)
    if (!FLAG.test(entry))
      throw fail(`versionFlags entry "${entry}" must look like name=--version`);
  return config;
}

/** The flag that makes `name` print its version. */
export function versionFlag(config: Configuration, name: string): string {
  for (const entry of config.versionFlags) {
    const match = FLAG.exec(entry);
    if (match?.[1] === name) return match[2] as string;
  }
  return "--version";
}
