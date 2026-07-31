/**
 * sypi-core/paths — every filesystem location sypi touches. Global
 * state lives under `~/.sypi/`; the only in-repo path ever read
 * is the explicit `.sypi/` override.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { projectStateKey } from "../packages/coding-agent/src/core/state-paths.ts";

const DAY_MS = 86_400_000;

/** The shipped binary — what a child session is launched with. */
const HOST_BINARY = "sypi";

/**
 * The host binary to fall back on. sypi also ships as a package installed into
 * the upstream host, and in that layout only the host's own binary is on PATH.
 */
const HOST_BINARY_FALLBACK = "pi";

function onPath(name: string): boolean {
  const suffixes =
    process.platform === "win32" ? (process.env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const suffix of suffixes) {
      if (existsSync(join(dir, `${name}${suffix}`))) return true;
    }
  }
  return false;
}

/**
 * The command that re-launches this harness for a headless child session. The
 * fallback applies only when it is actually installed and ours is not — with
 * neither present the spawn should fail naming the command we ship. Resolved
 * per call rather than memoized, so a test that rewrites PATH sees its answer.
 */
export function hostCommand(): string {
  if (onPath(HOST_BINARY)) return HOST_BINARY;
  return onPath(HOST_BINARY_FALLBACK) ? HOST_BINARY_FALLBACK : HOST_BINARY;
}

/** Product state home (`~/.sypi` or SYPI_CODING_AGENT_DIR). */
export function agentDir(): string {
  const override = process.env["SYPI_CODING_AGENT_DIR"];
  if (override !== undefined && override !== "") return override;
  return join(homedir(), ".sypi");
}

/** Where product-installed extensions live. */
export function extensionsDir(): string {
  return join(agentDir(), "extensions");
}

/** Root of all sypi global state. */
export function sypiHome(): string {
  return agentDir();
}

export function projectSlug(cwd: string): string {
  return projectStateKey(cwd);
}

/** Global state subdir, created on demand: `<home>/<sub>`. */
export function stateDir(sub: string): string {
  const dir = join(sypiHome(), sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Owner-local raw benchmark artifacts; never written into a repository. */
export function benchmarkRunsDir(): string {
  return stateDir("benchmarks");
}

/** Per-project state subdir, created on demand: `<home>/<sub>/<slug>`. */
export function projectDir(sub: string, cwd: string): string {
  const dir = join(sypiHome(), sub, projectSlug(cwd));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function scratchRoot(): string {
  return stateDir("scratch");
}

/**
 * Per-session throwaway scratch dir, created on demand:
 * `<home>/scratch/<session>`. The session component is reduced to a
 * single safe path segment so a caller can never escape the scratch root.
 */
export function scratchDir(session: string): string {
  const safe = basename(session).replace(/[^a-zA-Z0-9._-]/g, "_");
  const segment = safe === "" || safe === "." || safe === ".." ? "default" : safe;
  const dir = join(scratchRoot(), segment);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export interface SweepScratchOptions {
  /** On-disk name of the active session's dir; never removed, even if stale. */
  readonly exclude?: string;
  /** Wall-clock reference in ms; defaults to `Date.now()` (injected by tests). */
  readonly now?: number;
}

/**
 * Delete per-session scratch dirs under {@link scratchRoot} older than
 * `maxAgeDays`. Symlinks are skipped (`lstat`) so a sweep never escapes the
 * scratch root. Crash-safe; `<= 0` disables the sweep. Returns names removed.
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
 * Where the extension loader keeps transpiled modules. Not created here: the
 * loader makes it, and a sweep over a directory that does not exist is a no-op.
 */
export function transpileCacheDir(): string {
  return join(sypiHome(), "cache", "transpile");
}

/**
 * Where the session list keeps its per-file summaries. The load path writes it
 * and cannot import this module, so it mirrors this path and a test asserts the
 * two agree. Derived data: deleting it costs one slow listing.
 */
export function sessionSummaryCachePath(): string {
  return join(sypiHome(), "cache", "sessions.json");
}

const MB = 1024 * 1024;

/**
 * Trim {@link transpileCacheDir} back under `maxMb`, oldest write first. An
 * entry is keyed by the module's absolute path, so re-transpiling a file
 * overwrites its entry and the cache only grows through paths that never
 * recur — a checkout under a temp dir, a removed extension, an install that
 * moved. Evicting one costs nothing; evicting a live one costs a single
 * re-transpile, after which it is the newest entry rather than the oldest.
 * Symlinks and subdirectories are skipped, `<= 0` disables. Returns names
 * removed.
 */
export function sweepTranspileCache(maxMb: number): string[] {
  if (!Number.isFinite(maxMb) || maxMb <= 0) return [];
  const root = transpileCacheDir();
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const entries: { name: string; size: number; mtimeMs: number }[] = [];
  let total = 0;
  for (const name of names) {
    try {
      const stat = lstatSync(join(root, name));
      if (!stat.isFile()) continue;
      entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
      total += stat.size;
    } catch {
      // vanished or unreadable entry — skip it, keep measuring the rest
    }
  }
  const budget = maxMb * MB;
  if (total <= budget) return [];
  const removed: string[] = [];
  for (const entry of entries.toSorted((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= budget) break;
    try {
      rmSync(join(root, entry.name), { force: true });
      total -= entry.size;
      removed.push(entry.name);
    } catch {
      // unreadable entry — leave it, the next sweep tries again
    }
  }
  return removed;
}

/**
 * Explicit user-created project override dir (`<cwd>/.sypi`) — the ONE
 * in-repo path sypi honors. Returns undefined when absent; never creates it.
 */
export function projectOverrideDir(cwd: string): string | undefined {
  const dir = join(cwd, ".sypi");
  try {
    // A project override is a real directory in the trusted project, not a
    // file or a link to state elsewhere.
    return lstatSync(dir).isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** Product settings file. */
export function settingsPath(): string {
  return join(agentDir(), "settings.json");
}

/** Product credential file. */
export function authPath(): string {
  return join(agentDir(), "auth.json");
}

/** sypi's global state file (active profile, caches, misc switches). */
export function statePath(): string {
  return join(sypiHome(), "state.json");
}
