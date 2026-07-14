/**
 * jardopi CLI shared plumbing: catalog + manifest IO, content hashing,
 * copy/remove, settings.json bookkeeping, profile seeding.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { createInterface } from "node:readline/promises";

export interface CatalogExtension {
  name: string;
  tier: number;
  ready: boolean;
  optional?: boolean;
  needsCore?: string[];
  deps?: string[];
}

export interface Catalog {
  core: { path: string; installTo: string };
  extensions: CatalogExtension[];
}

export interface ManifestEntry {
  hash: string;
  tier: number;
}

export interface Manifest {
  core?: { hash: string };
  extensions: Record<string, ManifestEntry>;
  /** Extensions this machine opts out of; sync respects these. */
  ignore: string[];
}

export interface CliEnv {
  /** Repo root (where extensions.json lives). */
  repoRoot: string;
  /** Pi agent dir (~/.pi/agent or PI_CODING_AGENT_DIR). */
  agentDir: string;
  /** Answer prompts non-interactively. */
  yes: boolean;
}

export function resolveEnv(repoRoot: string, flags: Set<string>): CliEnv {
  const override = process.env["PI_CODING_AGENT_DIR"];
  const agentDir =
    override !== undefined && override !== "" ? override : join(homedir(), ".pi", "agent");
  return {
    repoRoot,
    agentDir,
    yes: flags.has("--yes") || flags.has("-y") || !process.stdout.isTTY,
  };
}

export function readCatalog(repoRoot: string): Catalog {
  const raw = readFileSync(join(repoRoot, "extensions.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("extensions" in parsed)) {
    throw new Error("extensions.json: invalid catalog");
  }
  return parsed as Catalog;
}

export function manifestPath(env: CliEnv): string {
  return join(env.agentDir, "jardopi", "installed.json");
}

export function readManifest(env: CliEnv): Manifest {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath(env), "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const manifest = parsed as Partial<Manifest>;
      return {
        extensions: manifest.extensions ?? {},
        ignore: manifest.ignore ?? [],
        ...(manifest.core !== undefined ? { core: manifest.core } : {}),
      };
    }
  } catch {
    // no manifest yet
  }
  return { extensions: {}, ignore: [] };
}

export function writeManifest(env: CliEnv, manifest: Manifest): void {
  mkdirSync(join(env.agentDir, "jardopi"), { recursive: true });
  writeFileSync(manifestPath(env), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Deterministic content hash of a directory tree (skips node_modules, tests). */
export function hashDir(dir: string): string {
  const hash = createHash("sha256");
  const walk = (current: string): void => {
    for (const name of readdirSync(current).toSorted()) {
      if (name === "node_modules" || name === ".git") continue;
      const full = join(current, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        hash.update(relative(dir, full));
        hash.update("\0");
        hash.update(readFileSync(full));
      }
    }
  };
  walk(dir);
  return hash.digest("hex").slice(0, 16);
}

/** Replace-copy a directory (removes stale files at the destination). */
export function replaceDir(src: string, dest: string): void {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
}

/**
 * Install an extension dir: replace-copy, then rewrite core imports for the
 * installed layout. In-repo, extensions import `../../core/index.ts`; once
 * installed under `<agent>/extensions/<name>/`, core lives at
 * `<agent>/jardopi/core/`, so the relative path becomes `../../jardopi/core/`.
 */
export function installExtensionDir(src: string, dest: string): void {
  replaceDir(src, dest);
  rewriteCoreImports(dest);
}

function rewriteCoreImports(dir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      rewriteCoreImports(full);
    } else if (name.endsWith(".ts")) {
      const content = readFileSync(full, "utf8");
      const patched = content.replaceAll("../../core/", "../../jardopi/core/");
      if (patched !== content) writeFileSync(full, patched);
    }
  }
}

/**
 * Converge runtime deps of installed extensions into `<agentDir>/node_modules`,
 * where Node resolution finds them from `<agentDir>/extensions/<name>/`.
 * Versions are pinned by the repo package.json `dependencies`. Returns the dep
 * names npm was run for; empty when nothing was needed or already satisfied.
 */
export function installDeps(
  env: CliEnv,
  catalog: Catalog,
  installed: string[],
  run: (args: string[], cwd: string) => void = runNpm,
): string[] {
  const names = new Set(installed);
  const declaring = catalog.extensions.filter(
    (ext) => names.has(ext.name) && (ext.deps?.length ?? 0) > 0,
  );
  if (declaring.length === 0) return [];

  const repoDeps = readRepoDependencies(env.repoRoot);
  const wanted = new Map<string, string>();
  for (const ext of declaring) {
    for (const dep of ext.deps ?? []) {
      const spec = repoDeps[dep];
      if (spec === undefined) {
        throw new Error(
          `extension "${ext.name}" declares dep "${dep}" but it is not in package.json dependencies`,
        );
      }
      wanted.set(dep, spec);
    }
  }

  const desired = Object.fromEntries(
    [...wanted.entries()].toSorted(([a], [b]) => a.localeCompare(b)),
  );
  const pkgPath = join(env.agentDir, "package.json");
  let current: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) current = parsed as Record<string, unknown>;
  } catch {
    // no deps package.json yet
  }
  const satisfied =
    JSON.stringify(current["dependencies"] ?? {}) === JSON.stringify(desired) &&
    Object.keys(desired).every((dep) => existsSync(join(env.agentDir, "node_modules", dep)));
  if (satisfied) return [];

  mkdirSync(env.agentDir, { recursive: true });
  // Merge so machine-local keys (e.g. npm's allowScripts approvals) survive.
  const pkg = { ...current, name: "jardopi-agent-deps", private: true, dependencies: desired };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  run(["install", "--no-fund", "--no-audit"], env.agentDir);
  return Object.keys(desired);
}

function runNpm(args: string[], cwd: string): void {
  execFileSync("npm", args, { cwd, stdio: "inherit" });
}

function readRepoDependencies(repoRoot: string): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  if (typeof parsed !== "object" || parsed === null) return {};
  const deps = (parsed as Record<string, unknown>)["dependencies"];
  if (typeof deps !== "object" || deps === null) return {};
  const out: Record<string, string> = {};
  for (const [name, spec] of Object.entries(deps)) {
    if (typeof spec === "string") out[name] = spec;
  }
  return out;
}

/** Update the bookkeeping key in Pi's settings.json (never touches other keys). */
export function patchSettings(env: CliEnv, installedExtensions: string[]): void {
  const path = join(env.agentDir, "settings.json");
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed === "object" && parsed !== null) settings = parsed as Record<string, unknown>;
  } catch {
    // fresh settings
  }
  if (installedExtensions.length === 0) {
    delete settings["jardopi"];
  } else {
    settings["jardopi"] = { extensions: installedExtensions.toSorted() };
  }
  mkdirSync(env.agentDir, { recursive: true });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

const SEED_PROFILES: Record<string, object> = {
  personal: { permissions: "default" },
  work: { permissions: "default" },
};

/** Seed jardopi/profiles + state.json on first install (never overwrites). */
export function seedProfiles(env: CliEnv): void {
  const profilesDir = join(env.agentDir, "jardopi", "profiles");
  mkdirSync(profilesDir, { recursive: true });
  for (const [name, body] of Object.entries(SEED_PROFILES)) {
    const path = join(profilesDir, `${name}.json`);
    if (!existsSync(path)) writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
  }
  const statePath = join(env.agentDir, "jardopi", "state.json");
  if (!existsSync(statePath)) {
    writeFileSync(statePath, `${JSON.stringify({ activeProfile: "personal" }, null, 2)}\n`);
  }
}

/** y/n prompt; auto-answers `fallback` when non-interactive. */
export async function ask(question: string, fallback: boolean, env: CliEnv): Promise<boolean> {
  if (env.yes) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `))
      .trim()
      .toLowerCase();
    if (answer === "") return fallback;
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}
