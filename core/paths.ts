/**
 * jardopi-core/paths — every filesystem location jardopi touches.
 *
 * Layout (PLAN Part 1): Pi owns `~/.pi/agent/` (override: PI_CODING_AGENT_DIR).
 * All jardopi global state lives under `<agent>/jardopi/`; per-project data is
 * keyed by a stable path slug. jardopi never writes into a user's repo — the
 * only in-repo path ever *read* is the explicit `.pi/jardopi/` override.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

const DAY_MS = 86_400_000;

/** Pi's agent home (`~/.pi/agent` or PI_CODING_AGENT_DIR). */
export function agentDir(): string {
  const override = process.env["PI_CODING_AGENT_DIR"];
  if (override !== undefined && override !== "") return override;
  return join(homedir(), ".pi", "agent");
}

/** Where Pi loads extensions from. */
export function extensionsDir(): string {
  return join(agentDir(), "extensions");
}

/** Root of all jardopi global state. */
export function jardopiHome(): string {
  return join(agentDir(), "jardopi");
}

/** Stable slug for a project path: `<basename>-<8 hex of sha256(abs path)>`. */
export function projectSlug(cwd: string): string {
  const abs = resolve(cwd);
  const hash = createHash("sha256").update(abs).digest("hex").slice(0, 8);
  const name = basename(abs).replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${name}-${hash}`;
}

/** Global state subdir, created on demand: `<home>/jardopi/<sub>`. */
export function stateDir(sub: string): string {
  const dir = join(jardopiHome(), sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Per-project state subdir, created on demand: `<home>/jardopi/<sub>/<slug>`. */
export function projectDir(sub: string, cwd: string): string {
  const dir = join(jardopiHome(), sub, projectSlug(cwd));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Root of every per-session scratch dir: `<home>/jardopi/scratch`. */
export function scratchRoot(): string {
  return stateDir("scratch");
}

/**
 * Per-session throwaway scratch dir, created on demand:
 * `<home>/jardopi/scratch/<session>`. The session component is reduced to a
 * single safe path segment so a caller can never escape the scratch root.
 */
export function scratchDir(session: string): string {
  const safe = basename(session).replace(/[^a-zA-Z0-9._-]/g, "_");
  const segment = safe === "" || safe === "." || safe === ".." ? "default" : safe;
  const dir = join(scratchRoot(), segment);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Options for {@link sweepScratch}. */
export interface SweepScratchOptions {
  /** On-disk name of the active session's dir; never removed, even if stale. */
  readonly exclude?: string;
  /** Wall-clock reference in ms; defaults to `Date.now()` (injected by tests). */
  readonly now?: number;
}

/**
 * Delete per-session scratch dirs under {@link scratchRoot} whose mtime is older
 * than `maxAgeDays`. Strictly confined to the scratch root: only real, direct
 * subdirectories are candidates (symlinks and files are skipped via `lstat`), so
 * a sweep can never remove anything outside the root — it never touches the
 * user's repo. Crash-safe: a missing root or an unreadable/vanished entry is
 * skipped, never thrown. A non-finite or `<= 0` `maxAgeDays` disables the sweep.
 * Returns the names removed.
 */
export function sweepScratch(maxAgeDays: number, opts?: SweepScratchOptions): string[] {
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return [];
  const root = scratchRoot();
  const now = opts?.now ?? Date.now();
  const ttl = maxAgeDays * DAY_MS;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (name === opts?.exclude) continue;
    const full = join(root, name);
    try {
      const stat = lstatSync(full);
      if (!stat.isDirectory()) continue;
      if (now - stat.mtimeMs > ttl) {
        rmSync(full, { recursive: true, force: true });
        removed.push(name);
      }
    } catch {
      // vanished or unreadable entry — skip it, keep sweeping the rest
    }
  }
  return removed;
}

/**
 * Explicit user-created project override dir (`<cwd>/.pi/jardopi`) — the ONE
 * in-repo path jardopi honors. Returns undefined when absent; never creates it.
 */
export function projectOverrideDir(cwd: string): string | undefined {
  const dir = join(cwd, ".pi", "jardopi");
  return existsSync(dir) ? dir : undefined;
}

/** Pi's settings.json path (patched by the installer). */
export function settingsPath(): string {
  return join(agentDir(), "settings.json");
}

/** Pi's native OAuth store. */
export function authPath(): string {
  return join(agentDir(), "auth.json");
}

/** jardopi's global state file (active profile, caches, misc switches). */
export function statePath(): string {
  return join(jardopiHome(), "state.json");
}
