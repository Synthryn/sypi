/**
 * sypi-core/subagents/seed — the roster's on-disk lifecycle.
 *
 * Bundled role defs are seeded into the user's roster dir on first run and kept
 * in sync afterwards ONLY while the file still matches the bytes that were
 * seeded, recorded in a per-file hash sidecar. The moment a file diverges it is
 * a hand edit and is never written again — a role's prompt is meant to be
 * edited, so an upgrade that silently reverted one would be a data loss bug.
 * `loadAllDefs` then layers the three sources into what a spawn actually sees.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmdirSync,
  type Stats,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { sypiHome } from "../../packages/coding-agent/src/core/paths.ts";
import {
  type AgentDef,
  loadAgentDefsFromDirs,
  PRIOR_ROSTER_FILE_HASHES,
  projectAgentsDir,
  RENAMED_ROLE_SEEDS,
  repoAgentsDir,
  rosterDir,
} from "./agentdefs.ts";
import { isRoleId, ROLE_IDS, rosterAgentDefs } from "./roster.ts";

/** Sidecar sentinel marking a file as hand-edited, so `seedRoster()` never
 *  auto-overwrites it on a future bundled change. */
export const SEED_EDITED = "edited";

const LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_MS = 15;
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
const platformNoFollow = (constants as Partial<Record<"O_NOFOLLOW", number>>).O_NOFOLLOW;
const PLATFORM_NOFOLLOW =
  platformNoFollow === undefined || platformNoFollow === 0 ? undefined : platformNoFollow;

interface FilePolicy {
  readonly noFollow: number | undefined;
}

interface BoundFile {
  readonly stat: Stats;
  readonly text: string;
}

interface BoundDirectory {
  readonly path: string;
  readonly stat: Stats;
}

type BoundRead =
  | { readonly kind: "missing" }
  | { readonly kind: "unsafe" }
  | ({ readonly kind: "file" } & BoundFile);

interface SeedHashState {
  readonly hashes: Record<string, string>;
  readonly source: BoundRead;
}

export interface SeedRosterOptions {
  /** Deterministic parent-substitution seam. Production callers leave this absent. */
  readonly beforeRosterSeed?: (path: string) => void;
  /** Deterministic race seam. Production callers leave this absent. */
  readonly beforeRosterUpdate?: (path: string) => void;
  /** Deterministic lock-contention seam. Production callers leave this absent. */
  readonly lockWaitMs?: number;
  /** `null` exercises unavailable `O_NOFOLLOW`; numeric inputs are ignored. */
  readonly noFollow?: number | null;
}

/**
 * The full def roster for a cwd: built-in roles, then user-global
 * (`rosterDir()`) then project overrides — later scopes win on name
 * collision. Malformed override files are dropped; the diagnostic surfaces them.
 */
export function loadAllDefs(cwd: string, projectTrusted = false): Map<string, AgentDef> {
  const merged = rosterAgentDefs(cwd);
  const projectDir = projectAgentsDir(cwd, projectTrusted);
  const dirs = projectDir === undefined ? [rosterDir()] : [rosterDir(), projectDir];
  const { defs } = loadAgentDefsFromDirs(dirs);
  for (const [name, def] of defs) {
    // A stale override predating `delegate` inherits the base's delegate:true
    // rather than silently losing the spawn gate; an explicit `false` still
    // revokes it, and non-roster defs are untouched.
    const base = merged.get(name);
    merged.set(
      name,
      isRoleId(name) && base?.delegate === true && def.delegate === undefined
        ? { ...def, delegate: true }
        : def,
    );
  }
  return merged;
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function sameLock(a: Stats, b: Stats): boolean {
  return (
    a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs && a.birthtimeMs === b.birthtimeMs
  );
}

function ensureDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) return false;
  }
  try {
    mkdirSync(path, { mode: 0o700 });
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function bindDirectory(path: string): BoundDirectory | undefined {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() ? { path, stat } : undefined;
  } catch {
    return undefined;
  }
}

function sameDirectory(directory: BoundDirectory): boolean {
  const current = bindDirectory(directory.path);
  return current !== undefined && sameFile(directory.stat, current.stat);
}

function rosterPaths(): { readonly parent: BoundDirectory; readonly roster: string } | undefined {
  const root = resolve(sypiHome());
  if (!ensureDirectory(root)) return undefined;
  const parent = join(root, "subagents");
  if (!ensureDirectory(parent)) return undefined;
  const boundParent = bindDirectory(parent);
  return boundParent === undefined
    ? undefined
    : { parent: boundParent, roster: join(parent, "roster") };
}

function withRosterLock<T>(
  parent: BoundDirectory,
  body: () => T,
  waitMs = LOCK_WAIT_MS,
): { readonly held: true; readonly value: T } | { readonly held: false } {
  const lock = join(parent.path, ".roster-seed.lock");
  const deadline = Date.now() + waitMs;
  let held = false;
  let heldLock: Stats | undefined;
  for (;;) {
    if (!sameDirectory(parent)) return { held: false };
    try {
      mkdirSync(lock, { mode: 0o700 });
      heldLock = lstatSync(lock);
      held = true;
      break;
    } catch (error) {
      if (!isErrorCode(error, "EEXIST")) return { held: false };
      try {
        const stat = lstatSync(lock);
        if (!stat.isDirectory() || stat.isSymbolicLink()) return { held: false };
      } catch (statError) {
        if (isErrorCode(statError, "ENOENT")) continue;
        return { held: false };
      }
      if (Date.now() >= deadline) return { held: false };
      sleepSync(LOCK_RETRY_MS);
    }
  }
  try {
    return { held: true, value: body() };
  } finally {
    if (held && heldLock !== undefined) {
      try {
        // Do not remove a replacement lock left by external recovery while
        // this writer was still running.
        if (sameLock(heldLock, lstatSync(lock))) rmdirSync(lock);
      } catch {
        // An external cleanup may have removed a crashed process's lock.
      }
    }
  }
}

function readBoundFile(path: string, policy: FilePolicy): BoundRead {
  let checked: Stats;
  try {
    checked = lstatSync(path);
  } catch (error) {
    return isErrorCode(error, "ENOENT") ? { kind: "missing" } : { kind: "unsafe" };
  }
  if (
    policy.noFollow === undefined ||
    !checked.isFile() ||
    checked.isSymbolicLink() ||
    checked.nlink !== 1
  ) {
    return { kind: "unsafe" };
  }
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(checked, opened) || !opened.isFile() || opened.nlink !== 1) {
      return { kind: "unsafe" };
    }
    return { kind: "file", stat: opened, text: readFileSync(fd, "utf8") };
  } catch {
    return { kind: "unsafe" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function writeOpenFile(fd: number, text: string): void {
  ftruncateSync(fd, 0);
  const bytes = Buffer.from(text);
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (written === 0) throw new Error("roster file write made no progress");
    offset += written;
  }
}

function createBoundFile(path: string, text: string, policy: FilePolicy): boolean {
  let fd: number | undefined;
  try {
    const noFollow = policy.noFollow ?? 0;
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
      0o600,
    );
    writeOpenFile(fd, text);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

type BoundWrite = "written" | "changed" | "unwritable";

function updateBoundFile(
  path: string,
  bound: BoundFile,
  expectedHash: string,
  text: string,
  policy: FilePolicy,
  beforeUpdate?: (path: string) => void,
): BoundWrite {
  if (policy.noFollow === undefined) return "unwritable";
  beforeUpdate?.(path);
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDWR | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(bound.stat, opened) || !opened.isFile() || opened.nlink !== 1) return "changed";
    if (sha256(readFileSync(fd, "utf8")) !== expectedHash) return "changed";
    writeOpenFile(fd, text);
    return "written";
  } catch (error) {
    if (
      isErrorCode(error, "EACCES") ||
      isErrorCode(error, "EPERM") ||
      isErrorCode(error, "EROFS")
    ) {
      return "unwritable";
    }
    return "changed";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function rewriteBoundFile(
  path: string,
  policy: FilePolicy,
  rewrite: (current: string) => string | undefined,
): boolean {
  if (policy.noFollow === undefined) return false;
  let checked: Stats;
  try {
    checked = lstatSync(path);
  } catch {
    return false;
  }
  if (!checked.isFile() || checked.isSymbolicLink() || checked.nlink !== 1) return false;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDWR | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(checked, opened) || !opened.isFile() || opened.nlink !== 1) return false;
    const next = rewrite(readFileSync(fd, "utf8"));
    if (next === undefined) return false;
    writeOpenFile(fd, next);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readSeedHashes(path: string, policy: FilePolicy): SeedHashState {
  const source = readBoundFile(path, policy);
  const hashes: Record<string, string> = {};
  if (source.kind !== "file") return { hashes, source };
  try {
    const parsed: unknown = JSON.parse(source.text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") hashes[key] = value;
      }
    }
  } catch {
    // Corrupt sidecar is regenerable only while its inode stays bound.
  }
  return { hashes, source };
}

function writeSeedHashes(
  path: string,
  state: SeedHashState,
  policy: FilePolicy,
): "written" | "unsafe" | "unwritable" {
  const text = `${JSON.stringify(state.hashes, null, 2)}\n`;
  if (state.source.kind === "unsafe") return "unsafe";
  if (state.source.kind === "missing") {
    return createBoundFile(path, text, policy) ? "written" : "unsafe";
  }
  const result = updateBoundFile(path, state.source, sha256(state.source.text), text, policy);
  return result === "written" ? "written" : result === "unwritable" ? "unwritable" : "unsafe";
}

function reconcileOldRosterSeeds(dir: string, policy: FilePolicy): string[] {
  const notices: string[] = [];
  for (const [oldId, { to, body }] of Object.entries(RENAMED_ROLE_SEEDS)) {
    const oldPath = join(dir, `${oldId}.md`);
    const source = readBoundFile(oldPath, policy);
    if (source.kind === "missing") continue;
    if (source.kind !== "file") {
      notices.push(`subagents: kept unsafe ${oldId}.md (role renamed to ${to}.md)`);
      continue;
    }
    if (source.text !== body) {
      notices.push(`subagents: kept your edited ${oldId}.md (role renamed to ${to}.md)`);
      continue;
    }
    try {
      const current = lstatSync(oldPath);
      if (!sameFile(source.stat, current) || current.nlink !== 1) {
        notices.push(`subagents: kept changed ${oldId}.md (role renamed to ${to}.md)`);
        continue;
      }
      unlinkSync(oldPath);
    } catch {
      notices.push(`subagents: kept unreadable ${oldId}.md (role renamed to ${to}.md)`);
    }
  }
  return notices;
}

function seedRosterLocked(
  dir: string,
  parent: BoundDirectory,
  policy: FilePolicy,
  options: SeedRosterOptions,
): string[] {
  if (!sameDirectory(parent)) {
    return ["subagents: roster path changed during seed — skipped seed"];
  }
  if (!ensureDirectory(dir))
    return ["subagents: roster path is not a private directory — skipped seed"];
  const roster = bindDirectory(dir);
  if (roster === undefined)
    return ["subagents: roster path is not a private directory — skipped seed"];
  if (!sameDirectory(parent) || !sameDirectory(roster)) {
    return ["subagents: roster path changed during seed — skipped seed"];
  }
  const notices = reconcileOldRosterSeeds(dir, policy);
  const sidecarPath = join(dir, ".seed-hashes.json");
  const state = readSeedHashes(sidecarPath, policy);
  let dirty = false;
  for (const id of ROLE_IDS) {
    let bundled: string;
    try {
      bundled = readFileSync(join(repoAgentsDir(), `${id}.md`), "utf8");
    } catch {
      continue;
    }
    const key = `${id}.md`;
    const dst = join(dir, key);
    const bundledHash = sha256(bundled);
    const source = readBoundFile(dst, policy);
    if (source.kind === "missing") {
      if (createBoundFile(dst, bundled, policy)) state.hashes[key] = bundledHash;
      else state.hashes[key] = SEED_EDITED;
      dirty = true;
      continue;
    }
    if (source.kind === "unsafe") {
      state.hashes[key] = SEED_EDITED;
      dirty = true;
      continue;
    }
    const fileHash = sha256(source.text);
    const recorded = state.hashes[key];
    if (recorded === SEED_EDITED) continue;
    const knownUnedited =
      recorded === undefined
        ? fileHash === bundledHash || (PRIOR_ROSTER_FILE_HASHES[id] ?? []).includes(fileHash)
        : fileHash === recorded;
    if (!knownUnedited) {
      state.hashes[key] = SEED_EDITED;
      dirty = true;
      continue;
    }
    if (fileHash === bundledHash) {
      if (recorded !== bundledHash) {
        state.hashes[key] = bundledHash;
        dirty = true;
      }
      continue;
    }
    const update = updateBoundFile(
      dst,
      source,
      fileHash,
      bundled,
      policy,
      options.beforeRosterUpdate,
    );
    if (update === "written") {
      state.hashes[key] = bundledHash;
      dirty = true;
    } else if (update === "changed") {
      state.hashes[key] = SEED_EDITED;
      dirty = true;
    } else {
      notices.push(`subagents: kept read-only ${key} — bundled update not applied`);
    }
  }
  if (dirty) {
    const result = writeSeedHashes(sidecarPath, state, policy);
    if (result === "unsafe") {
      notices.push("subagents: kept linked or changed .seed-hashes.json — hashes not updated");
    } else if (result === "unwritable") {
      notices.push("subagents: kept read-only .seed-hashes.json — hashes not updated");
    }
  }
  return notices;
}

/** Seed bundled roster defs without following linked roster state. */
export function seedRoster(options: SeedRosterOptions = {}): string[] {
  const paths = rosterPaths();
  if (paths === undefined)
    return ["subagents: roster parent is not a private directory — skipped seed"];
  const policy: FilePolicy = {
    noFollow: options.noFollow === null ? undefined : PLATFORM_NOFOLLOW,
  };
  const result = withRosterLock(
    paths.parent,
    () => {
      options.beforeRosterSeed?.(paths.roster);
      return seedRosterLocked(paths.roster, paths.parent, policy, options);
    },
    options.lockWaitMs,
  );
  return result.held ? result.value : ["subagents: roster seed lock unavailable — skipped seed"];
}

/** Mark a roster file hand-edited under the same lock used by seeding. */
export function markRosterFileEdited(fileName: string): void {
  const paths = rosterPaths();
  if (paths === undefined) return;
  const policy: FilePolicy = { noFollow: PLATFORM_NOFOLLOW };
  withRosterLock(paths.parent, () => {
    if (!ensureDirectory(paths.roster)) return;
    const path = join(paths.roster, ".seed-hashes.json");
    const state = readSeedHashes(path, policy);
    state.hashes[fileName] = SEED_EDITED;
    writeSeedHashes(path, state, policy);
  });
}

/** Rewrite one roster file and anchor its edit while holding the seed lock. */
export function rewriteRosterFileEdited(
  fileName: string,
  rewrite: (current: string) => string | undefined,
): boolean {
  if (!/^[a-z0-9][a-z0-9_-]*\.md$/u.test(fileName)) return false;
  const paths = rosterPaths();
  if (paths === undefined) return false;
  const policy: FilePolicy = { noFollow: PLATFORM_NOFOLLOW };
  const result = withRosterLock(paths.parent, () => {
    if (!ensureDirectory(paths.roster)) return false;
    if (!rewriteBoundFile(join(paths.roster, fileName), policy, rewrite)) return false;
    const sidecarPath = join(paths.roster, ".seed-hashes.json");
    const state = readSeedHashes(sidecarPath, policy);
    state.hashes[fileName] = SEED_EDITED;
    writeSeedHashes(sidecarPath, state, policy);
    return true;
  });
  return result.held && result.value;
}
