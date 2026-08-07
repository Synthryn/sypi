import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** How long a successful registry check stays fresh before the next launch re-queries. */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** npm registry endpoint that reports the latest published version of the package. */
export const UPDATE_CHECK_REGISTRY_URL =
  "https://registry.npmjs.org/@synthryn/sypi-coding-agent/latest";

/** Package whose latest published version the launch-time check queries. */
export const UPDATE_CHECK_PACKAGE = "@synthryn/sypi-coding-agent";

/**
 * Registry versions must be plain stable versions. A prerelease on the
 * `latest` dist-tag (an accidental `npm publish` without `--tag`) must never
 * be offered as an update: a beta reads as a stable upgrade otherwise, and a
 * nightly user would be told to "upgrade" to the same minor.
 */
const REGISTRY_VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;

/** True when the version carries a prerelease suffix (`0.5.0-dev.20260807.ab12`). */
export function isPrereleaseVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+-/u.test(version);
}

/** Network budget for a single registry query. */
const FETCH_TIMEOUT_MS = 10_000;

export interface UpdateCheckResult {
  readonly latestVersion: string;
  readonly available: boolean;
}

export interface UpdateCheckOptions {
  readonly currentVersion: string;
  readonly cachePath: string;
  /** Skip the check entirely (SYPI_OFFLINE / --offline). Default false. */
  readonly offline?: boolean;
  /** Settings toggle; check is on by default. Default true. */
  readonly enabled?: boolean;
  /** HTTP fetch; default: globalThis.fetch with AbortSignal.timeout(10_000). Never called in tests. */
  readonly fetch?: (
    url: string,
    init?: { signal?: AbortSignal },
  ) => Promise<{
    ok: boolean;
    json(): Promise<unknown>;
  }>;
  /** Cache reads; default fs.readFileSync utf8. Missing file (ENOENT) → no cache. */
  readonly readFile?: (path: string) => string;
  /** Cache writes; default fs.writeFileSync utf8. */
  readonly writeFile?: (path: string, contents: string) => void;
  /** Parent dir creation; default fs.mkdirSync recursive. */
  readonly mkdir?: (dir: string) => void;
  /** Clock; default Date.now. */
  readonly now?: () => number;
}

interface UpdateCache {
  checkedAt: number;
  version: string;
}

function parseCache(value: unknown): UpdateCache | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.checkedAt !== "number" || typeof record.version !== "string") {
    return undefined;
  }
  return { checkedAt: record.checkedAt, version: record.version };
}

function parseRegistryVersion(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  return typeof record.version === "string" ? record.version : undefined;
}

function parseVersionSegments(value: string): [number, number, number] {
  const withoutPrefix = value.startsWith("v") ? value.slice(1) : value;
  const segments = withoutPrefix.split(".");
  const parts: number[] = [];
  for (let i = 0; i < 3; i++) {
    const parsed = segments[i] === undefined ? 0 : parseInt(segments[i], 10);
    parts.push(Number.isNaN(parsed) ? 0 : parsed);
  }
  return [parts[0], parts[1], parts[2]];
}

/**
 * Compare two versions by their first three numeric segments; a leading "v" is
 * ignored and any non-numeric segment counts as 0. Never throws.
 */
export function isUpdateAvailable(current: string, latest: string): boolean {
  const currentParts = parseVersionSegments(current);
  const latestParts = parseVersionSegments(latest);
  for (let i = 0; i < 3; i++) {
    if (latestParts[i] > currentParts[i]) return true;
    if (latestParts[i] < currentParts[i]) return false;
  }
  return false;
}

/**
 * True when the version carries a prerelease marker after its numeric core —
 * a beta/nightly build, never a stable release. Both the current `-beta.`
 * scheme and the earlier `-dev.` marker count.
 */
export function isBetaVersion(version: string): boolean {
  const withoutPrefix = version.startsWith("v") ? version.slice(1) : version;
  return /^\d+\.\d+\.\d+-/u.test(withoutPrefix);
}

/**
 * The launch-time notice text for an available update. A beta current build is
 * labeled so the running channel is never mistaken for a stable release; the
 * numeric comparison already keeps a prerelease from reading as a downgrade.
 */
export function updateAvailableNotice(currentVersion: string, latestVersion: string): string {
  const channel = isBetaVersion(currentVersion) ? "beta build: " : "";
  return `${channel}update available: v${latestVersion} - run "sypi update" to install`;
}

/**
 * Launch-time registry check for a newer published version. Every failure path
 * is silent: network errors, non-ok responses, malformed payloads, and cache
 * IO errors all yield undefined without logging or surfacing.
 */
export async function checkForUpdate(
  options: UpdateCheckOptions,
): Promise<UpdateCheckResult | undefined> {
  if (options.offline === true || options.enabled === false) return undefined;

  const now = options.now ?? Date.now;
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, "utf8"));
  const writeFile =
    options.writeFile ??
    ((path: string, contents: string) => writeFileSync(path, contents, "utf8"));
  const mkdir = options.mkdir ?? ((dir: string) => mkdirSync(dir, { recursive: true }));
  const fetch =
    options.fetch ??
    ((url: string, init?: { signal?: AbortSignal }) => globalThis.fetch(url, init));

  let cache: UpdateCache | undefined;
  try {
    cache = parseCache(JSON.parse(readFile(options.cachePath)));
  } catch {
    cache = undefined;
  }
  if (
    cache !== undefined &&
    now() - cache.checkedAt < UPDATE_CHECK_INTERVAL_MS &&
    // A cache written by an older build may hold a prerelease that was never
    // re-validated; treat it as no cache so the registry re-answers.
    REGISTRY_VERSION_PATTERN.test(cache.version)
  ) {
    return {
      latestVersion: cache.version,
      available: isUpdateAvailable(options.currentVersion, cache.version),
    };
  }

  let version: string;
  try {
    const response = await fetch(UPDATE_CHECK_REGISTRY_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const payload: unknown = await response.json();
    const registryVersion = parseRegistryVersion(payload);
    if (registryVersion === undefined) return undefined;
    version = registryVersion;
  } catch {
    return undefined;
  }
  if (!REGISTRY_VERSION_PATTERN.test(version)) return undefined;

  try {
    mkdir(dirname(options.cachePath));
    writeFile(options.cachePath, JSON.stringify({ checkedAt: now(), version }));
  } catch {
    // Best-effort cache write; a failure (read-only state dir, quota, EACCES)
    // must not surface or change the result.
  }

  return {
    latestVersion: version,
    available: isUpdateAvailable(options.currentVersion, version),
  };
}
