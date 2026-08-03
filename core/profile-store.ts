/**
 * Profile state, persistence, trusted project overrides, and resolution.
 */
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  projectOverrideDir,
  statePath,
  stateDir,
} from "../packages/coding-agent/src/core/paths.ts";
import {
  getProfileField,
  type Profile,
  type ProfileDiagnostic,
  type ProfileReport,
  PROFILE_SCHEMA_URL,
  profileDiagnostics,
} from "@synthryn/sypi-coding-agent";

/** One mtime-cache slot: parsed value plus source file identity. */
export interface MtimeEntry<V> {
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
  value: V;
}

/** Read a file through an mtime cache, invalidating failed reads and parses. */
export function readFileMtimeCached<V>(
  cache: Map<string, MtimeEntry<V>>,
  path: string,
  parse: (raw: string) => V,
  fallback: (error: unknown) => V,
): V {
  let mtimeMs: number;
  let ctimeMs: number;
  let size: number;
  try {
    const stat = statSync(path);
    mtimeMs = stat.mtimeMs;
    ctimeMs = stat.ctimeMs;
    size = stat.size;
  } catch (error) {
    cache.delete(path);
    return fallback(error);
  }
  const hit = cache.get(path);
  if (
    hit !== undefined &&
    hit.mtimeMs === mtimeMs &&
    hit.ctimeMs === ctimeMs &&
    hit.size === size
  ) {
    return hit.value;
  }
  let value: V;
  try {
    value = parse(readFileSync(path, "utf8"));
  } catch (error) {
    cache.delete(path);
    return fallback(error);
  }
  cache.set(path, { mtimeMs, ctimeMs, size, value });
  return value;
}

export interface SypiState {
  activeProfile?: string;
  /** Misc cross-session switches (cached versions, flags). */
  cache?: Record<string, unknown>;
}

export const DEFAULT_PROFILE = "personal";
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function isProfileName(value: unknown): value is string {
  return typeof value === "string" && PROFILE_NAME_PATTERN.test(value);
}

function requireProfileName(value: string): string {
  if (!isProfileName(value)) throw new Error(`invalid profile name ${JSON.stringify(value)}`);
  return value;
}

/**
 * Last-known-good state, kept in memory. A transient or mid-write read
 * returns this instead of `{}`, so a blank state never masquerades as
 * "no active profile" and drives a silent reset to default.
 */
let lastGoodState: SypiState | undefined;
let cachedStatePath: string | undefined;

/** mtime-keyed cache of the last valid state.json parse (single slot; path-guarded). */
let stateCache: MtimeEntry<SypiState> | undefined;

/** mtime-keyed cache of profile reads, keyed by profile file path. */
const profileCache = new Map<string, MtimeEntry<ProfileReport>>();

/** mtime-keyed cache of project `.sypi/profile` pins, keyed by pin file path. */
const pinCache = new Map<string, MtimeEntry<string>>();

function syncStateCache(path: string): void {
  if (path !== cachedStatePath) {
    cachedStatePath = path;
    lastGoodState = undefined;
    stateCache = undefined;
  }
}

/**
 * Read `sypi/state.json`. A genuine first run yields empty state; a
 * transient or corrupt read reuses the last-known-good instead.
 */
export function readState(): SypiState {
  const path = statePath();
  syncStateCache(path);
  let mtimeMs: number;
  let size: number;
  try {
    const stat = statSync(path);
    mtimeMs = stat.mtimeMs;
    size = stat.size;
  } catch {
    // Absent (first run) or a transient stat error — the last good, else empty.
    return lastGoodState ?? {};
  }
  // Unchanged file: serve the cached parse without a read (the hot path).
  if (stateCache !== undefined && stateCache.mtimeMs === mtimeMs && stateCache.size === size) {
    return stateCache.value;
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    // A transient read error — the last good, else empty.
    return lastGoodState ?? {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      lastGoodState = parsed as SypiState;
      stateCache = { mtimeMs, size, value: lastGoodState };
      return lastGoodState;
    }
  } catch {
    // Present but unparseable — a partial write caught mid-truncate by another
    // process. Keep the last good rather than resetting to default.
  }
  return lastGoodState ?? {};
}

/**
 * Shallow-merge a patch into `sypi/state.json`, written atomically (temp
 * file + rename) so a concurrent reader never observes a truncated file.
 */
export function writeState(patch: Partial<SypiState>): SypiState {
  stateDir("."); // ensure sypi home exists
  const path = statePath();
  const next = { ...readState(), ...patch };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
  cachedStatePath = path;
  lastGoodState = next;
  // The rename changed the file's mtime; drop the cached slot so the next read
  // re-stats and re-parses the just-written file rather than serving a stale hit.
  stateCache = undefined;
  return next;
}

/** Resolve the active profile name; trusted projects may supply a local pin. */
export function activeProfile(cwd?: string, trusted = false): string {
  if (trusted && cwd !== undefined) {
    const override = projectOverrideDir(cwd);
    if (override !== undefined) {
      const pin = join(override, "profile");
      // Missing pin → statSync throws → fallback "" (an absent pin is not a pin).
      const name = readFileMtimeCached(
        pinCache,
        pin,
        (raw) => raw.trim(),
        () => "",
      );
      if (isProfileName(name)) return name;
    }
  }
  const active = readState().activeProfile;
  return isProfileName(active) ? active : DEFAULT_PROFILE;
}

export function profilePath(name: string): string {
  const validName = requireProfileName(name);
  return join(stateDir("profiles"), `${validName}.json`);
}

export function listProfiles(): string[] {
  const dir = stateDir("profiles");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5))
      .filter(isProfileName)
      .toSorted();
  } catch {
    return [];
  }
}

/** Parse + validate one profile's raw JSON into the profile and its diagnostics. */
function parseProfile(name: string, raw: string): ProfileReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unparseable";
    const diagnostic = { path: "", issue: "unreadable", reason, layer: "profile" } as const;
    return { profile: undefined, diagnostics: [diagnostic] };
  }
  const diagnostics = profileDiagnostics(parsed, "profile");
  if (!isPlainObject(parsed) || diagnostics.some((entry) => entry.issue !== "unknown")) {
    return { profile: undefined, diagnostics };
  }
  // `$schema` is an editor annotation, not profile data — drop it on read so
  // it never leaks into the Profile object (writeProfile re-seeds it).
  const body: Record<string, unknown> = { ...parsed };
  delete body["$schema"];
  return { profile: { name, ...(body as Omit<Profile, "name">) }, diagnostics };
}

/** The report for one profile: an absent file is empty rather than diagnosed. */
export function readProfileReport(name: string): ProfileReport {
  if (!isProfileName(name)) return { profile: undefined, diagnostics: [] };
  // mtime-cached, so a hand-edited file is re-diagnosed exactly once per edit.
  return readFileMtimeCached(
    profileCache,
    profilePath(name),
    (raw) => parseProfile(name, raw),
    () => ({ profile: undefined, diagnostics: [] }),
  );
}

/**
 * Read one profile; undefined when the file is missing or fails validation.
 * {@link readProfileReport} says which field failed and why.
 */
export function readProfile(name: string): Profile | undefined {
  return readProfileReport(name).profile;
}

/** Write a profile file, seeding the editor `$schema` pointer at the top. */
export function writeProfile(profile: Profile): void {
  const { name, ...body } = profile;
  // Re-seed the canonical `$schema` first so an editor picks it up; drop any
  // inbound pointer (a round-tripped profile may carry a stale one).
  const rest: Record<string, unknown> = { ...body };
  delete rest["$schema"];
  const withSchema = { $schema: PROFILE_SCHEMA_URL, ...rest };
  const path = profilePath(name);
  writeFileSync(path, `${JSON.stringify(withSchema, null, 2)}\n`);
  // Drop the cached parse so an immediate readProfile reflects this write even if
  // the new mtime collides with the cached one (same-millisecond rewrite).
  profileCache.delete(path);
}

/** File a project may drop in its override dir to layer fields over the active profile. */
const PROJECT_OVERRIDE_FILE = "profile.json";

/** One project override read: the body when it validated, plus what was wrong with it. */
interface OverrideRead {
  readonly body: Record<string, unknown> | undefined;
  readonly diagnostics: readonly ProfileDiagnostic[];
}

/** mtime-keyed cache of project profile overrides, keyed by override file path. */
const overrideCache = new Map<string, MtimeEntry<OverrideRead>>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merge one layer over another: a block present on both merges key by key, any
 * other value (scalar, array, gate list) is replaced outright. One level deep
 * is the whole shape — profile blocks nest at most one object below the top,
 * and a partially-merged array would be a worse answer than a replaced one.
 */
function mergeLayer(
  base: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] = isPlainObject(current) && isPlainObject(value) ? { ...current, ...value } : value;
  }
  return out;
}

/**
 * Read a project's `.sypi/profile.json`. Absent, unparseable, or failing the
 * same strict gate a profile file faces → undefined, and the global profile
 * stands alone rather than the session dying on a repo's typo.
 */
function readProjectOverride(cwd: string): OverrideRead {
  const empty: OverrideRead = { body: undefined, diagnostics: [] };
  const dir = projectOverrideDir(cwd);
  if (dir === undefined) return empty;
  return readFileMtimeCached(
    overrideCache,
    join(dir, PROJECT_OVERRIDE_FILE),
    (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unparseable";
        const diagnostic = { path: "", issue: "unreadable", reason, layer: "project" } as const;
        return { body: undefined, diagnostics: [diagnostic] };
      }
      const diagnostics = profileDiagnostics(parsed, "project");
      const usable =
        isPlainObject(parsed) && !diagnostics.some((one) => one.issue !== "unknown")
          ? parsed
          : undefined;
      return { body: usable, diagnostics };
    },
    () => empty,
  );
}

/**
 * Everything wrong with the layers {@link resolveProfile} just read, profile
 * file first. Empty means both layers are clean or absent.
 */
export function resolvedProfileDiagnostics(cwd?: string, trusted = false): ProfileDiagnostic[] {
  const own = readProfileReport(activeProfile(cwd, trusted)).diagnostics;
  const project = !trusted || cwd === undefined ? [] : readProjectOverride(cwd).diagnostics;
  return [...own, ...project];
}

/**
 * The active profile resolved through its layers, later wins:
 *
 * 1. bundled defaults — seeded into the global file on first run, never
 *    clobbering a user edit; anything still unset falls to a code default
 * 2. global state — `<state>/profiles/<name>.json`, the profile the user edits
 * 3. project override — `<cwd>/.sypi/profile.json`, honored only after the
 *    caller confirms project trust, merged block by block over layer 2
 *
 * A trusted project's `.sypi/profile` pin beats `state.json`, which beats
 * `personal`. Calls are untrusted by default and resolve global layers only.
 */
export function resolveProfile(cwd?: string, trusted = false): Profile | undefined {
  const name = activeProfile(cwd, trusted);
  const global = readProfile(name);
  const override = !trusted || cwd === undefined ? undefined : readProjectOverride(cwd).body;
  if (override === undefined) return global;
  const merged = mergeLayer({ ...global }, override);
  delete merged["$schema"];
  delete merged["name"]; // the file names the profile; a layer never renames it
  return { name, ...(merged as Omit<Profile, "name">) };
}

/** Layer responsible for one value shown by the profile editor. */
export type ProfileValueSource = "profile" | "project" | "default";

/** One effective profile value together with the layer that supplied it. */
export interface ResolvedProfileField {
  readonly value: unknown;
  readonly source: ProfileValueSource;
}

export interface ResolveProfileFieldOptions {
  readonly cwd?: string;
  readonly trusted?: boolean;
  readonly defaultValue?: unknown;
}

/**
 * Resolve one editor field without hiding whether it came from the named
 * profile, the active trusted-project layer, or its domain default.
 */
export function resolveProfileField(
  name: string,
  path: string,
  options: ResolveProfileFieldOptions = {},
): ResolvedProfileField {
  const own = readProfile(name);
  const ownValue = own === undefined ? undefined : getProfileField(own, path);
  const trusted = options.trusted ?? false;
  const isActive = name === activeProfile(options.cwd, trusted);
  if (isActive && trusted && options.cwd !== undefined) {
    const override = readProjectOverride(options.cwd).body;
    const projectValue =
      override === undefined ? undefined : getProfileField({ name, ...override } as Profile, path);
    if (projectValue !== undefined) {
      const effective = resolveProfile(options.cwd, true);
      return {
        value: effective === undefined ? projectValue : getProfileField(effective, path),
        source: "project",
      };
    }
  }
  if (ownValue !== undefined) return { value: ownValue, source: "profile" };
  return { value: options.defaultValue, source: "default" };
}

/** Drop profile state, override, and file-read caches (tests). */
export function resetProfileStore(): void {
  lastGoodState = undefined;
  cachedStatePath = undefined;
  stateCache = undefined;
  profileCache.clear();
  pinCache.clear();
  overrideCache.clear();
}
