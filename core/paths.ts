/**
 * sypi-core/paths — every filesystem location sypi touches. Global
 * state lives under `<agent>/sypi/`; the only in-repo path ever read
 * is the explicit `.pi/sypi/` override.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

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

/** Root of all sypi global state. */
export function sypiHome(): string {
  return join(agentDir(), "sypi");
}

export function projectSlug(cwd: string): string {
  const abs = resolve(cwd);
  const hash = createHash("sha256").update(abs).digest("hex").slice(0, 8);
  const name = basename(abs).replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${name}-${hash}`;
}

/** Global state subdir, created on demand: `<home>/sypi/<sub>`. */
export function stateDir(sub: string): string {
  const dir = join(sypiHome(), sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Per-project state subdir, created on demand: `<home>/sypi/<sub>/<slug>`. */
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
 * `<home>/sypi/scratch/<session>`. The session component is reduced to a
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
 * Explicit user-created project override dir (`<cwd>/.pi/sypi`) — the ONE
 * in-repo path sypi honors. Returns undefined when absent; never creates it.
 */
export function projectOverrideDir(cwd: string): string | undefined {
  const dir = join(cwd, ".pi", "sypi");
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

/** sypi's global state file (active profile, caches, misc switches). */
export function statePath(): string {
  return join(sypiHome(), "state.json");
}
