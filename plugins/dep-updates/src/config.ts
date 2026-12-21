import { isPluginHostId } from "@synthryn/sypi/sdk/host";
import { LEVELS, type Level } from "./cvss.ts";

export const ECOSYSTEMS = ["node", "cargo", "python", "go"] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];
export const MANAGERS = ["auto", "npm", "pnpm", "yarn"] as const;
export const JUMPS = ["patch", "minor", "major"] as const;
export type Jump = (typeof JUMPS)[number];
export const TARGETS = ["latest", "wanted"] as const;
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];

/** A consented endpoint: the folder prefix (or exact URL) a GET may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: string;
  readonly url: string;
}

/** Package settings (Settings > Plugins tab > Package settings > Dependency updates settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** The ecosystems looked at; the others are ignored. */
  readonly ecosystems: readonly Ecosystem[];
  /** Which package manager checks and upgrades package.json projects; auto reads the lockfile. */
  readonly packageManager: (typeof MANAGERS)[number];
  /** Folders searched for programs before the usual ones (node_modules/.bin is not on the list). */
  readonly path: readonly string[];
  /** Package names (or `*` patterns) never listed. */
  readonly ignore: readonly string[];
  /** The smallest version jump listed. */
  readonly minJump: Jump;
  /** Whether Go modules that are only needed indirectly are left out. */
  readonly directOnly: boolean;
  /** Whether a security audit runs next to the outdated check, where the tool has one. */
  readonly audit: boolean;
  /** Whether crates.io is asked for the latest version when `cargo outdated` is not installed. */
  readonly registryLookups: boolean;
  /** Crates asked of the registry at most per scan. */
  readonly registryLimit: number;
  /** The consented GET destinations (written by the guided setup); crates.io must be covered. */
  readonly destinations: readonly Destination[];
  /** Seconds one outdated or audit command may run. */
  readonly timeoutSeconds: number;
  /** Seconds a finished scan is reused; Rescan and a changed setting scan again at once. */
  readonly cacheSeconds: number;
  /** What an upgrade moves to: the newest version or the newest the manifest allows. */
  readonly upgradeTo: (typeof TARGETS)[number];
  /** Seconds an upgrade call waits before it leaves the command running in the background. */
  readonly waitSeconds: number;
  /** Seconds an upgrade may run before it is stopped. */
  readonly upgradeTimeoutSeconds: number;
  /** Bytes of each of stdout and stderr kept; the end is kept. */
  readonly outputBytes: number;
  /** Upgrades running at once. */
  readonly maxRunning: number;
  /** Whether an upgrade is listed in the host's Jobs tray with its output. */
  readonly hostJobs: boolean;
  /** Packages drawn per page of the panel. */
  readonly rowsShown: number;
  /** Rows `deps.outdated` returns at most. */
  readonly toolRows: number;
  /** Whether each package shows its changelog or release page address. */
  readonly showLinks: boolean;
  readonly askLabel: string;
  readonly upgradeLabel: string;
  /** The message the ask button puts in the composer: {name} {current} {wanted} {latest} {ecosystem} {jump}. */
  readonly askPrompt: string;
  /** The message for a package the audit flags that is not behind: {name} {ecosystem} {advisory}. */
  readonly advisoryPrompt: string;
  readonly jumpTones: Readonly<Record<Jump, Tone>>;
  readonly securityTone: Tone;
  /** Whether CVEs in CISA's known-exploited list are marked (one large download per lookup). */
  readonly kev: boolean;
  /** Lockfile releases asked of OSV at most per lookup. */
  readonly vulnPackages: number;
  /** Advisories read in full (severity, fixed versions) at most per lookup. */
  readonly vulnDetails: number;
  readonly vulnTones: Readonly<Record<Level, Tone>>;
  /** Where OSV is asked (a folder URL ending in `/`); a self-hosted mirror goes here. */
  readonly osvUrl: string;
  /** The CISA known-exploited feed (or a mirror of it). */
  readonly kevUrl: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  ecosystems: ECOSYSTEMS,
  packageManager: "auto",
  path: [],
  ignore: [],
  minJump: "patch",
  directOnly: true,
  audit: true,
  registryLookups: true,
  registryLimit: 30,
  destinations: [],
  timeoutSeconds: 120,
  cacheSeconds: 120,
  upgradeTo: "latest",
  waitSeconds: 60,
  upgradeTimeoutSeconds: 600,
  outputBytes: 12000,
  maxRunning: 2,
  hostJobs: true,
  rowsShown: 10,
  toolRows: 100,
  showLinks: true,
  askLabel: "Ask the agent",
  upgradeLabel: "Upgrade",
  askPrompt:
    "Upgrade {name} ({ecosystem}) from {current} to {latest}: read its changelog, make the {jump} upgrade, fix what breaks and run the tests.",
  advisoryPrompt:
    "{name} ({ecosystem}) has a security advisory ({advisory}): find the fix, apply it and run the tests.",
  jumpTones: { major: "danger", minor: "warning", patch: "info" },
  securityTone: "danger",
  kev: false,
  vulnPackages: 1500,
  vulnDetails: 100,
  osvUrl: "https://api.osv.dev/v1/",
  kevUrl: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
  vulnTones: {
    critical: "danger",
    high: "danger",
    moderate: "warning",
    low: "info",
    unknown: "neutral",
  },
};

export const SETUP =
  "crates.io is not connected. Run the palette action “Connect an HTTP API” for https://crates.io/api/v1/crates/, " +
  'or list a consented GET destination under "destinations" in the package settings.';

export const vulnSetup = (config: Pick<Configuration, "osvUrl">) =>
  `OSV is not connected. Run the palette action “Connect an HTTP API” for ${config.osvUrl} (GET and POST), ` +
  'or list consented GET and POST destinations under "destinations" in the package settings.';
export const kevSetup = (config: Pick<Configuration, "kevUrl">) =>
  `CISA's known-exploited list is not connected: run “Connect an HTTP API” for ${config.kevUrl.slice(0, config.kevUrl.lastIndexOf("/") + 1)}, or turn kev off.`;

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  registryLimit: [1, 100],
  timeoutSeconds: [5, 600],
  cacheSeconds: [0, 3600],
  waitSeconds: [1, 300],
  upgradeTimeoutSeconds: [10, 3600],
  outputBytes: [1000, 24000],
  maxRunning: [1, 8],
  rowsShown: [1, 12],
  vulnPackages: [1, 5000],
  vulnDetails: [1, 300],
  toolRows: [1, 200],
};
const FLAGS = [
  "enabled",
  "directOnly",
  "audit",
  "registryLookups",
  "hostJobs",
  "showLinks",
  "kev",
] as const;
const LABELS = { askLabel: 32, upgradeLabel: 32, askPrompt: 240, advisoryPrompt: 240 } as const;

const fail = (why: string) => new Error(`Invalid dep-updates configuration: ${why}`);

function words(value: unknown, key: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 128)
  )
    throw fail(`${key} must be a list of up to 64 short strings`);
  return value as string[];
}

const oneOf = <T extends string>(value: unknown, key: string, allowed: readonly T[]): T => {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value))
    throw fail(`${key} must be one of ${allowed.join(", ")}`);
  return value as T;
};

function tonesOf<K extends string>(
  given: unknown,
  key: string,
  keys: readonly K[],
  defaults: Readonly<Record<K, Tone>>,
): Record<K, Tone> {
  if (!given || typeof given !== "object" || Array.isArray(given))
    throw fail(`${key} must be an object`);
  const tones: Record<string, Tone> = { ...defaults };
  for (const [name, tone] of Object.entries(given)) {
    if (!(keys as readonly string[]).includes(name)) throw fail(`${key} has unknown ${name}`);
    tones[name] = oneOf(tone, `${key}.${name}`, TONES);
  }
  return tones;
}

function destinationsOf(value: unknown): Destination[] {
  if (!Array.isArray(value) || value.length > 64) throw fail("destinations must be a list");
  return (value as unknown[]).map((entry): Destination => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw fail("a destination must be an object");
    const { destinationId, destinationRevision, method, url } = entry as Record<string, unknown>;
    if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
      throw fail("a destination needs destinationId and destinationRevision");
    if (typeof method !== "string") throw fail("a destination needs a method");
    if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
      throw fail("a destination url must be an http(s) URL");
    return { destinationId, destinationRevision, method, url };
  });
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(LABELS),
    ...FLAGS,
    "ecosystems",
    "packageManager",
    "path",
    "ignore",
    "minJump",
    "upgradeTo",
    "destinations",
    "jumpTones",
    "securityTone",
    "vulnTones",
    "osvUrl",
    "kevUrl",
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
  for (const [key, max] of Object.entries(LABELS) as [keyof typeof LABELS, number][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given === "" || given.length > max)
      throw fail(`${key} must be text of 1 to ${max} characters`);
    out[key] = given;
  }
  if (input["ecosystems"] !== undefined)
    out["ecosystems"] = words(input["ecosystems"], "ecosystems").map((name) => {
      const ecosystem = ECOSYSTEMS.find((candidate) => candidate === name);
      if (ecosystem === undefined) throw fail(`ecosystems has unknown ${name}`);
      return ecosystem;
    });
  if (input["ignore"] !== undefined) out["ignore"] = words(input["ignore"], "ignore");
  if (input["path"] !== undefined) {
    const path = words(input["path"], "path");
    if (path.some((entry) => !entry.startsWith("/") && !/^[A-Za-z]:[\\/]/u.test(entry)))
      throw fail("path entries must be absolute folders");
    out["path"] = path;
  }
  if (input["packageManager"] !== undefined)
    out["packageManager"] = oneOf(input["packageManager"], "packageManager", MANAGERS);
  if (input["minJump"] !== undefined) out["minJump"] = oneOf(input["minJump"], "minJump", JUMPS);
  if (input["upgradeTo"] !== undefined)
    out["upgradeTo"] = oneOf(input["upgradeTo"], "upgradeTo", TARGETS);
  if (input["securityTone"] !== undefined)
    out["securityTone"] = oneOf(input["securityTone"], "securityTone", TONES);
  if (input["jumpTones"] !== undefined)
    out["jumpTones"] = tonesOf(input["jumpTones"], "jumpTones", JUMPS, DEFAULTS.jumpTones);
  for (const key of ["osvUrl", "kevUrl"] as const) {
    const given = input[key];
    if (given === undefined) continue;
    const text = typeof given === "string" ? given : "";
    const url = URL.canParse(text) ? new URL(text) : undefined;
    if (
      !url ||
      text.length > 512 ||
      !/^https?:$/u.test(url.protocol) ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      (key === "osvUrl" && !url.pathname.endsWith("/"))
    )
      throw fail(
        `${key} must be an http(s) URL without credentials or query${key === "osvUrl" ? ", ending in /" : ""}`,
      );
    out[key] = text;
  }
  if (input["vulnTones"] !== undefined)
    out["vulnTones"] = tonesOf(input["vulnTones"], "vulnTones", LEVELS, DEFAULTS.vulnTones);
  if (input["destinations"] !== undefined)
    out["destinations"] = destinationsOf(input["destinations"]);
  return out;
}
