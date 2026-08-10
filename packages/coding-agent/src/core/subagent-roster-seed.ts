/**
 * Package-owned roster seeding lifecycle — the on-disk lifecycle of the
 * user-editable subagent roster.
 *
 * Bundled role defs are seeded into the user's roster dir on first run and kept
 * in sync afterwards ONLY while the file still matches the bytes that were
 * seeded, recorded in a per-file hash sidecar. The moment a file diverges it is
 * a hand edit and is never written again — a role's prompt is meant to be
 * edited, so an upgrade that silently reverted one would be a data loss bug.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "../config.ts";
import { getBundledRosterDir } from "./roster-inspection.ts";
import {
  bindDirectory,
  type BoundDirectory,
  type BoundRead,
  createBoundFile,
  ensureDirectory,
  type FilePolicy,
  PLATFORM_NOFOLLOW,
  readBoundFile,
  rewriteBoundFile,
  sameDirectory,
  sha256,
  updateBoundFile,
  withRosterLock,
} from "./subagent-roster-seed-io.ts";
import { SUBAGENT_ROLE_IDS } from "./subagent-roster-preferences.ts";

/** Sidecar sentinel marking a file as hand-edited, so `seedSubagentRoster()` never
 *  auto-overwrites it on a future bundled change. */
export const SEED_EDITED = "edited";

interface SeedHashState {
  readonly hashes: Record<string, string>;
  readonly source: BoundRead;
}

export interface SeedRosterOptions {
  /** Product state home to seed under; defaults to the active agent dir. */
  readonly agentDir?: string;
  /** Deterministic parent-substitution seam. Production callers leave this absent. */
  readonly beforeRosterSeed?: (path: string) => void;
  /** Deterministic race seam. Production callers leave this absent. */
  readonly beforeRosterUpdate?: (path: string) => void;
  /** Deterministic lock-contention seam. Production callers leave this absent. */
  readonly lockWaitMs?: number;
  /** `null` exercises unavailable `O_NOFOLLOW`; numeric inputs are ignored. */
  readonly noFollow?: number | null;
}

function rosterPaths(
  home: string,
): { readonly parent: BoundDirectory; readonly roster: string } | undefined {
  const root = resolve(home);
  if (!ensureDirectory(root)) return undefined;
  const parent = join(root, "subagents");
  if (!ensureDirectory(parent)) return undefined;
  const boundParent = bindDirectory(parent);
  return boundParent === undefined
    ? undefined
    : { parent: boundParent, roster: join(parent, "roster") };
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
  const notices: string[] = [];
  const sidecarPath = join(dir, ".seed-hashes.json");
  const state = readSeedHashes(sidecarPath, policy);
  let dirty = false;
  for (const id of SUBAGENT_ROLE_IDS) {
    let bundled: string;
    try {
      bundled = readFileSync(join(getBundledRosterDir(), `${id}.md`), "utf8");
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
    const knownUnedited = recorded === undefined ? fileHash === bundledHash : fileHash === recorded;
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

function seedRosterHome(home: string, options: SeedRosterOptions): string[] {
  const paths = rosterPaths(home);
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

/** Seed bundled roster defs without following linked roster state. */
export function seedSubagentRoster(options: SeedRosterOptions = {}): string[] {
  return seedRosterHome(options.agentDir ?? getAgentDir(), options);
}

/** Mark a roster file hand-edited under the same lock used by seeding. */
export function markRosterFileEdited(fileName: string): void {
  const paths = rosterPaths(getAgentDir());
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
  const paths = rosterPaths(getAgentDir());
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
