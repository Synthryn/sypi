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
import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/**
 * Migrate off old seed files for renamed roles: an old `<oldId>.md` whose
 * bytes still exactly equal its known old bundled seed (never edited) is
 * removed in favor of `<to>.md`; a byte-mismatch is left in place and noted.
 */
function reconcileOldRosterSeeds(): string[] {
  const notices: string[] = [];
  for (const [oldId, { to, body }] of Object.entries(RENAMED_ROLE_SEEDS)) {
    const oldPath = join(rosterDir(), `${oldId}.md`);
    if (!existsSync(oldPath)) continue;
    try {
      if (readFileSync(oldPath, "utf8") === body) unlinkSync(oldPath);
      else notices.push(`subagents: kept your edited ${oldId}.md (role renamed to ${to}.md).`);
    } catch {
      notices.push(`subagents: kept unreadable ${oldId}.md (role renamed to ${to}.md).`);
    }
  }
  return notices;
}

/** Seed-hash sidecar: `<id>.md` → sha256 of the bundled content seeded. */
function seedHashesPath(): string {
  return join(rosterDir(), ".seed-hashes.json");
}

/** sha256 hex of UTF-8 text (seed reconcile). */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Read the seed-hash sidecar; {} when missing/corrupt (never throws). */
function readSeedHashes(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(seedHashesPath(), "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") out[key] = value;
      }
    }
  } catch {
    // missing or corrupt sidecar — treat as no recorded hashes
  }
  return out;
}

/** Seed the bundled roster defs into `rosterDir()`, keeping unedited ones in
 *  sync via a per-file content-hash sidecar; a hash mismatch means a
 *  hand-edit and is never touched again. Idempotent. */
export function seedRoster(): string[] {
  const notices = reconcileOldRosterSeeds();
  mkdirSync(rosterDir(), { recursive: true });
  const hashes = readSeedHashes();
  let dirty = false;
  for (const id of ROLE_IDS) {
    let bundled: string;
    try {
      bundled = readFileSync(join(repoAgentsDir(), `${id}.md`), "utf8");
    } catch {
      continue;
    }
    const key = `${id}.md`;
    const dst = join(rosterDir(), key);
    const bundledHash = sha256(bundled);
    let exists = false;
    try {
      const stat = lstatSync(dst);
      if (stat.isSymbolicLink()) {
        // User-owned links must never make a seed read from or write outside
        // the roster, including when the target is broken.
        hashes[key] = SEED_EDITED;
        dirty = true;
        continue;
      }
      exists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // An inaccessible entry is user-owned state. Keep it rather than
        // treating an inspection failure as permission to replace it.
        hashes[key] = SEED_EDITED;
        dirty = true;
        continue;
      }
    }
    if (!exists) {
      writeFileSync(dst, bundled);
      hashes[key] = bundledHash;
      dirty = true;
      continue;
    }
    let fileHash: string;
    try {
      fileHash = sha256(readFileSync(dst, "utf8"));
    } catch {
      // A directory, broken link, or unreadable file is user-owned state. Do
      // not replace it merely because it occupies a seeded filename.
      hashes[key] = SEED_EDITED;
      dirty = true;
      continue;
    }
    const recorded = hashes[key];
    if (recorded !== undefined) {
      // A hand-edited file is anchored forever — never clobber a custom edit.
      if (recorded === SEED_EDITED) continue;
      if (fileHash === recorded && bundledHash !== recorded) {
        writeFileSync(dst, bundled);
        hashes[key] = bundledHash;
        dirty = true;
      }
      continue;
    }
    const priorHashes = PRIOR_ROSTER_FILE_HASHES[id] ?? [];
    const unedited = fileHash === bundledHash || priorHashes.includes(fileHash);
    if (unedited) {
      if (fileHash !== bundledHash) writeFileSync(dst, bundled);
      hashes[key] = bundledHash;
    } else {
      // No sidecar, content matches neither the bundle nor a known prior —
      // can't prove it unedited, so treat it as hand-edited.
      hashes[key] = SEED_EDITED;
    }
    dirty = true;
  }
  if (dirty) writeFileSync(seedHashesPath(), `${JSON.stringify(hashes, null, 2)}\n`);
  return notices;
}

/** Mark a roster file hand-edited, so a future `seedRoster()` skips it. Called
 *  after the roster editor rewrites a file's frontmatter. */
export function markRosterFileEdited(fileName: string): void {
  mkdirSync(rosterDir(), { recursive: true });
  const hashes = readSeedHashes();
  hashes[fileName] = SEED_EDITED;
  writeFileSync(seedHashesPath(), `${JSON.stringify(hashes, null, 2)}\n`);
}
