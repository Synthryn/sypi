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
import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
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
  removeBoundFile,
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

/** Known prior bundled files, used only to migrate pre-sidecar roster state. */
export const PRIOR_ROSTER_FILE_HASHES: Readonly<Record<string, readonly string[]>> = {
  general: [
    "96b4239409969cfde761c9a3e0b884faa84444b18bee0a63eab7e85e42ac7ba0",
    "6741055327caa285c67df9d4e7c68f8739dfb7c2e5ee6a4f902942da7a4cf84f",
    "c589492264086480ad1247cb39937a9c1d80629cc5fbb9001a11d3cf3641e9dd",
  ],
  bulk: [
    "7a51c7fe125f9ffd03c2f15ddba80b2bb1f40a9aad02be6c0caa448458575283",
    "f32d305cf69575b988406d299e93b0ff510728fac1f4987c7efa71fa6a8d6ad1",
  ],
  "codebase-search": [
    "2aee7712110259e0c457b7e40b5fe9fba74fc56b205d5894fa64a486e0fe019e",
    "5c77cf743e571121e1af57cd2bfc53230bb891ff49c70647aeda3e0e7c97b824",
  ],
  "debug-oracle": ["2eefbc8b89031b407f97b4a421dad081aa4f015c064495a00a95854570be86fc"],
  "deep-backend": [
    "cb4407a04acaf2e74861dbceb8cf66c3c24cb566334cb9f9a18106cf96800391",
    "fe5013928f272bd30294e7dcfe2423738cda5c9a67ee9a169391f05edddcddb9",
  ],
  "deep-frontend": [
    "690e0080e930e37635953c0c6802a111d2a7d6f6434937d320e6e8f9bfdd9906",
    "af5006b198ceb1c127a8f5399a94e5dbca08570596fe7058e04025d5281843a4",
  ],
  "docs-research": ["0230bcbcd1709df61e325ee3524d52f23b2976829cda3d212ca3b278623f1523"],
  execution: [
    "3b0727a5e8bbdc77853581d8c122f2db44461ca223a0160f2cb446a99c6ea227",
    "96d603b2170c4fb3ee93bc235c6479f2c3d3e292896bc80db6f04c4604e8c27a",
  ],
  orchestrator: ["8578470b7b93e335474ae24df355aa5877497f82df82a3f4588fc831888afcad"],
  planner: [
    "ae35b10d2b5080ccdb7a8a41ad963cf3e767847a60f5e34e701d115e3e219605",
    "6c3966b3ea6bdac6ed94aeae8a80ff4d68eed8cdbb715b1b27fa66b087ed4700",
  ],
  quick: ["e83f263f70b3b004fbdfc0baaf48c55d9c37a8a993df1ac7133f75147b6c17b1"],
  "repo-analyst": [
    "83d7fb9d4256421aa21b2c5e4090c635c96c1da78e4046fdf6b93e8ae274e771",
    "0334bb1758b1908caf069674bae2d6f50182fcd0772926b912c0e266bd54d7fc",
  ],
  reviewer: ["78378906297e7db4663292896569d107af24bf2481f18bb124d4b11cef2d443e"],
};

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
  if (pruneStaleSeededFiles(dir, state, policy)) dirty = true;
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

/** Remove old bundled files while preserving untracked or edited custom roles. */
function pruneStaleSeededFiles(dir: string, state: SeedHashState, policy: FilePolicy): boolean {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  const current = new Set(SUBAGENT_ROLE_IDS.map((id) => `${id}.md`));
  let dirty = false;

  for (const entry of entries) {
    if (!entry.endsWith(".md") || current.has(entry)) continue;
    const recorded = state.hashes[entry];
    if (recorded === SEED_EDITED) continue;
    const path = join(dir, entry);
    const source = readBoundFile(path, policy);
    if (source.kind === "missing") {
      Reflect.deleteProperty(state.hashes, entry);
      dirty = true;
      continue;
    }
    if (source.kind !== "file") {
      state.hashes[entry] = SEED_EDITED;
      dirty = true;
      continue;
    }
    const fileHash = sha256(source.text);
    const priorHashes = PRIOR_ROSTER_FILE_HASHES[entry.slice(0, -3)] ?? [];
    if (recorded === undefined && !priorHashes.includes(fileHash)) {
      state.hashes[entry] = SEED_EDITED;
      dirty = true;
      continue;
    }
    if (recorded !== undefined && fileHash !== recorded) {
      state.hashes[entry] = SEED_EDITED;
      dirty = true;
      continue;
    }
    const removed = removeBoundFile(path, source, policy);
    if (removed === "removed") {
      Reflect.deleteProperty(state.hashes, entry);
      dirty = true;
    } else if (removed === "changed") {
      state.hashes[entry] = SEED_EDITED;
      dirty = true;
    }
  }

  for (const entry of Object.keys(state.hashes)) {
    if (!entry.endsWith(".md") || current.has(entry)) continue;
    if (readBoundFile(join(dir, entry), policy).kind === "missing") {
      Reflect.deleteProperty(state.hashes, entry);
      dirty = true;
    }
  }
  return dirty;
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

function resetRosterLocked(root: string, parent: BoundDirectory, roster: string): void {
  if (!sameDirectory(parent) || !ensureDirectory(roster))
    throw new Error("subagents: roster reset path is not a private directory");
  const boundRoster = bindDirectory(roster);
  if (boundRoster === undefined || !sameDirectory(parent) || !sameDirectory(boundRoster))
    throw new Error("subagents: roster path changed during reset");

  for (const entry of readdirSync(roster)) {
    if (!entry.endsWith(".md") && entry !== ".seed-hashes.json") continue;
    const path = join(roster, entry);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        continue;
      throw error;
    }
    if (!stat.isDirectory()) unlinkSync(path);
  }
  if (!sameDirectory(parent) || !sameDirectory(boundRoster))
    throw new Error("subagents: roster path changed during reset");

  const prefsPath = join(root, "subagents.json");
  try {
    unlinkSync(prefsPath);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
}

/** Clear global roster files and preferences while holding the seed lock. */
export function resetSubagentRoster(agentDir = getAgentDir()): void {
  const root = resolve(agentDir);
  const paths = rosterPaths(root);
  if (paths === undefined) throw new Error("subagents: roster reset path is unavailable");
  const result = withRosterLock(paths.parent, () => {
    resetRosterLocked(root, paths.parent, paths.roster);
    return true;
  });
  if (!result.held) throw new Error("subagents: roster reset lock unavailable — retry");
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
