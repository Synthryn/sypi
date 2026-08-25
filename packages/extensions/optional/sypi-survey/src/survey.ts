/**
 * sypi-survey/survey: the deterministic repository walk.
 *
 * Everything here is computed by code from the filesystem: git roots (including
 * a parent-of-repos layout where cwd holds several sibling checkouts), each
 * repo's name@version, its formatter/lint/test commands, and a shallow
 * directory skeleton. No model call, agent tokens, or `git` subprocess are
 * HEAD is resolved by reading `.git` directly so the walk stays fast and
 * side-effect free. Every read is bounded and failure-tolerant: an unreadable
 * file or a huge tree degrades the survey, it never throws.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Type, type Static } from "typebox";

/** Bumped when the artifact shape changes; an older cache reads as a miss. */
export const SURVEY_VERSION = 1;

/** Deepest directory level the skeleton ever walks. */
export const MAX_TREE_DEPTH = 3;
/** Most sibling dirs listed under one parent before the "+N more" tail. */
const MAX_CHILDREN = 8;
/** Hard ceiling on skeleton nodes — a pathological tree cannot hang startup. */
const MAX_NODES = 120;
/** Most git roots surveyed in a parent-of-repos layout. */
const MAX_REPOS = 12;

/** Directories that are never worth walking or listing. */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  "__pycache__",
  "venv",
  "tmp",
  "temp",
]);

// ── artifact shape ───────────────────────────────────────────────────────────

const TOOLCHAIN_SCHEMA = Type.Object({
  /** Formatter command, or null when the repo has none. */
  format: Type.Union([Type.String(), Type.Null()]),
  /** Lint command, or null when the repo has none. */
  lint: Type.Union([Type.String(), Type.Null()]),
  /** Test command, or null when the repo has none. */
  test: Type.Union([Type.String(), Type.Null()]),
});

const REPO_SCHEMA = Type.Object({
  /** Path relative to the surveyed cwd; "." for cwd itself. */
  rel: Type.String(),
  /** Absolute repo root. */
  root: Type.String(),
  /** Manifest name, or null when no manifest was found. */
  name: Type.Union([Type.String(), Type.Null()]),
  version: Type.Union([Type.String(), Type.Null()]),
  /** node | rust | go | python | unknown — how the manifest was read. */
  kind: Type.String(),
  /** Full HEAD sha (or raw HEAD content when unresolvable); null outside git. */
  head: Type.Union([Type.String(), Type.Null()]),
  /** Branch name when HEAD is a symbolic ref; null when detached or absent. */
  branch: Type.Union([Type.String(), Type.Null()]),
  toolchain: TOOLCHAIN_SCHEMA,
});

/** One directory of the skeleton, flattened pre-order (depth 0 is cwd itself). */
const TREE_SCHEMA = Type.Object({
  depth: Type.Number(),
  name: Type.String(),
  /** Total child dirs; the renderer reports the ones it did not list. */
  children: Type.Number(),
});

export const SURVEY_SCHEMA = Type.Object({
  version: Type.Number(),
  cwd: Type.String(),
  /** Cache key: git HEADs + manifest mtimes. Unchanged key means no recompute. */
  key: Type.String(),
  generatedAt: Type.Number(),
  repos: Type.Array(REPO_SCHEMA),
  tree: Type.Array(TREE_SCHEMA),
});

export type Toolchain = Static<typeof TOOLCHAIN_SCHEMA>;
export type RepoSurvey = Static<typeof REPO_SCHEMA>;
export type TreeEntry = Static<typeof TREE_SCHEMA>;
export type SurveyData = Static<typeof SURVEY_SCHEMA>;

// ── filesystem primitives (never throw) ──────────────────────────────────────

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined; // absent or unreadable — the caller degrades
  }
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !skipDir(entry.name))
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    return []; // unreadable dir — an empty level, not a failure
  }
}

function skipDir(name: string): boolean {
  return name.startsWith(".") || SKIP_DIRS.has(name);
}

// ── git HEAD, read straight off `.git` ───────────────────────────────────────

/** The repo's git dir, following a `.git` file (worktree/submodule); undefined outside git. */
function gitDir(root: string): string | undefined {
  const dot = join(root, ".git");
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(dot);
  } catch {
    return undefined;
  }
  if (stat.isDirectory()) return dot;
  if (!stat.isFile()) return undefined;
  const pointer = /^gitdir:\s*(.+)$/m.exec(readText(dot) ?? "")?.[1]?.trim();
  if (pointer === undefined || pointer === "") return undefined;
  return isAbsolute(pointer) ? pointer : resolve(root, pointer);
}

/** Resolve a ref name to a sha via the loose ref file, then `packed-refs`. */
function resolveRef(dir: string, ref: string): string | undefined {
  const loose = readText(join(dir, ref))?.trim();
  if (loose !== undefined && loose !== "") return loose;
  // A linked worktree keeps refs in the common dir, not its own git dir.
  const common = readText(join(dir, "commondir"))?.trim();
  if (common !== undefined && common !== "") {
    const commonDir = isAbsolute(common) ? common : resolve(dir, common);
    const shared = readText(join(commonDir, ref))?.trim();
    if (shared !== undefined && shared !== "") return shared;
    const packed = packedRef(commonDir, ref);
    if (packed !== undefined) return packed;
  }
  return packedRef(dir, ref);
}

function packedRef(dir: string, ref: string): string | undefined {
  const packed = readText(join(dir, "packed-refs"));
  if (packed === undefined) return undefined;
  for (const line of packed.split("\n")) {
    if (line.startsWith("#") || line.startsWith("^")) continue;
    const space = line.indexOf(" ");
    if (space === -1) continue;
    if (line.slice(space + 1).trim() === ref) return line.slice(0, space).trim();
  }
  return undefined;
}

export interface GitHead {
  /** Full sha, or the raw HEAD line when it cannot be resolved. */
  head: string | null;
  branch: string | null;
}

/** Current HEAD of `root` without shelling out; nulls outside a git repo. */
export function gitHead(root: string): GitHead {
  const dir = gitDir(root);
  if (dir === undefined) return { head: null, branch: null };
  const raw = readText(join(dir, "HEAD"))?.trim();
  if (raw === undefined || raw === "") return { head: null, branch: null };
  if (!raw.startsWith("ref: ")) return { head: raw, branch: null }; // detached
  const ref = raw.slice(5).trim();
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
  // An unborn branch (fresh `git init`) has no ref file yet — the raw line is
  // still an honest key component, so fall back to it rather than to null.
  return { head: resolveRef(dir, ref) ?? raw, branch };
}

// ── manifests ────────────────────────────────────────────────────────────────

/** Manifest filenames that key the cache, in detection order. */
const MANIFESTS = [
  "package.json",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "deno.json",
  "build.gradle",
  "pom.xml",
] as const;

export interface Manifest {
  kind: string;
  name: string | null;
  version: string | null;
  scripts: Record<string, string>;
}

const EMPTY_MANIFEST: Manifest = { kind: "unknown", name: null, version: null, scripts: {} };

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function readPackageJson(root: string): Manifest | undefined {
  const raw = readText(join(root, "package.json"));
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "node", name: null, version: null, scripts: {} }; // present but broken
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { kind: "node", name: null, version: null, scripts: {} };
  }
  const record = parsed as Record<string, unknown>;
  const rawScripts = record["scripts"];
  const scripts: Record<string, string> = {};
  if (typeof rawScripts === "object" && rawScripts !== null) {
    for (const [key, value] of Object.entries(rawScripts as Record<string, unknown>)) {
      if (typeof value === "string") scripts[key] = value;
    }
  }
  return { kind: "node", name: str(record["name"]), version: str(record["version"]), scripts };
}

/** First `key = "value"` in a TOML body — enough for name/version, no parser. */
function tomlValue(body: string, key: string): string | null {
  return new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m").exec(body)?.[1] ?? null;
}

/** The repo's manifest, or a null-filled one when the repo carries none. */
export function readManifest(root: string): Manifest {
  const pkg = readPackageJson(root);
  if (pkg !== undefined) return pkg;

  const cargo = readText(join(root, "Cargo.toml"));
  if (cargo !== undefined) {
    return {
      kind: "rust",
      name: tomlValue(cargo, "name"),
      version: tomlValue(cargo, "version"),
      scripts: {},
    };
  }

  const goMod = readText(join(root, "go.mod"));
  if (goMod !== undefined) {
    const module = /^module\s+(\S+)/m.exec(goMod)?.[1] ?? null;
    return { kind: "go", name: module, version: null, scripts: {} };
  }

  const pyproject = readText(join(root, "pyproject.toml"));
  if (pyproject !== undefined) {
    return {
      kind: "python",
      name: tomlValue(pyproject, "name"),
      version: tomlValue(pyproject, "version"),
      scripts: {},
    };
  }

  const deno = readText(join(root, "deno.json"));
  if (deno !== undefined) {
    try {
      const parsed: unknown = JSON.parse(deno);
      const record = typeof parsed === "object" && parsed !== null ? parsed : {};
      return {
        kind: "deno",
        name: str((record as Record<string, unknown>)["name"]),
        version: str((record as Record<string, unknown>)["version"]),
        scripts: {},
      };
    } catch {
      return { kind: "deno", name: null, version: null, scripts: {} };
    }
  }

  return EMPTY_MANIFEST;
}

// ── toolchain detection ──────────────────────────────────────────────────────

/** npm script names checked per slot, most specific first. */
const SCRIPT_NAMES: Record<keyof Toolchain, readonly string[]> = {
  format: ["format", "fmt"],
  lint: ["lint"],
  test: ["test"],
};

/** Config file → the command it implies, per slot. Checked after npm scripts. */
const CONFIG_FILES: Record<keyof Toolchain, ReadonlyArray<readonly [string, string]>> = {
  format: [
    ["oxfmt.toml", "oxfmt"],
    [".prettierrc", "prettier"],
    [".prettierrc.json", "prettier"],
    ["prettier.config.js", "prettier"],
    ["prettier.config.mjs", "prettier"],
    ["biome.json", "biome format"],
    ["rustfmt.toml", "cargo fmt"],
    ["ruff.toml", "ruff format"],
  ],
  lint: [
    [".oxlintrc.json", "oxlint"],
    ["eslint.config.js", "eslint"],
    ["eslint.config.mjs", "eslint"],
    [".eslintrc.json", "eslint"],
    [".eslintrc.cjs", "eslint"],
    ["biome.json", "biome lint"],
    [".golangci.yml", "golangci-lint run"],
    ["ruff.toml", "ruff check"],
  ],
  test: [
    ["vitest.config.ts", "vitest run"],
    ["vitest.config.js", "vitest run"],
    ["jest.config.js", "jest"],
    ["jest.config.ts", "jest"],
    ["pytest.ini", "pytest"],
    ["tox.ini", "tox"],
  ],
};

/** Language defaults, used only when neither a script nor a config file spoke. */
const KIND_DEFAULTS: Record<string, Toolchain> = {
  rust: { format: "cargo fmt", lint: "cargo clippy", test: "cargo test" },
  go: { format: "gofmt -l .", lint: "go vet ./...", test: "go test ./..." },
  deno: { format: "deno fmt", lint: "deno lint", test: "deno test" },
};

function scriptCommand(manifest: Manifest, slot: keyof Toolchain): string | null {
  for (const name of SCRIPT_NAMES[slot]) {
    if (manifest.scripts[name] !== undefined) {
      return name === "test" ? "npm test" : `npm run ${name}`;
    }
  }
  return null;
}

function configCommand(root: string, slot: keyof Toolchain): string | null {
  for (const [file, command] of CONFIG_FILES[slot]) {
    if (existsSync(join(root, file))) return command;
  }
  return null;
}

/**
 * The repo's formatter / lint / test commands. `null` means the repo genuinely
 * has none — stated explicitly by the renderer rather than omitted.
 */
export function detectToolchain(root: string, manifest: Manifest): Toolchain {
  const defaults = KIND_DEFAULTS[manifest.kind];
  const slot = (name: keyof Toolchain): string | null =>
    scriptCommand(manifest, name) ?? configCommand(root, name) ?? defaults?.[name] ?? null;
  return { format: slot("format"), lint: slot("lint"), test: slot("test") };
}

// ── repo discovery + cache key ───────────────────────────────────────────────

/** What the cache key is built from: HEAD plus every manifest's mtime+size. */
export interface RepoStamp {
  root: string;
  rel: string;
  head: string | null;
  branch: string | null;
  manifests: Array<{ file: string; stamp: string }>;
}

function isRepoRoot(dir: string): boolean {
  if (existsSync(join(dir, ".git"))) return true;
  return MANIFESTS.some((file) => existsSync(join(dir, file)));
}

function manifestStamps(root: string): Array<{ file: string; stamp: string }> {
  const out: Array<{ file: string; stamp: string }> = [];
  for (const file of MANIFESTS) {
    try {
      const stat = statSync(join(root, file));
      out.push({ file, stamp: `${stat.mtimeMs}:${stat.size}` });
    } catch {
      // absent manifest — nothing to key on
    }
  }
  return out;
}

function relOf(cwd: string, root: string): string {
  const rel = relative(cwd, root);
  return rel === "" ? "." : rel;
}

/**
 * Every repo root at or one level below `cwd`, stamped for the cache key. A
 * parent-of-repos layout (cwd holding sibling checkouts) yields one entry per
 * sibling; a plain project yields just cwd. Empty when neither cwd nor any
 * child looks like a repo — the caller then injects nothing.
 */
export function stampRepos(cwd: string): RepoStamp[] {
  const roots: string[] = [];
  if (isRepoRoot(cwd)) roots.push(cwd);
  for (const name of listDirs(cwd)) {
    if (roots.length >= MAX_REPOS) break;
    const child = join(cwd, name);
    if (isRepoRoot(child)) roots.push(child);
  }
  return roots.slice(0, MAX_REPOS).map((root) => {
    const { head, branch } = gitHead(root);
    return { root, rel: relOf(cwd, root), head, branch, manifests: manifestStamps(root) };
  });
}

/** Stable digest of the stamps — the whole point of the cache. */
export function surveyKey(stamps: readonly RepoStamp[]): string {
  const material = stamps
    .map(
      (stamp) =>
        `${stamp.rel}|${stamp.head ?? ""}|${stamp.manifests.map((m) => `${m.file}=${m.stamp}`).join(",")}`,
    )
    .join(";");
  return createHash("sha256").update(`${SURVEY_VERSION}\n${material}`).digest("hex").slice(0, 16);
}

// ── skeleton ─────────────────────────────────────────────────────────────────

/**
 * Shallow directory skeleton under `cwd`, flattened pre-order. Bounded by
 * depth, per-level width, and total node count, so a huge tree costs the same
 * as a small one. Every node records its full child count — including the
 * deepest level, which is counted but not walked — so the renderer can always
 * say how many dirs it left out. The depth-0 entry is cwd itself.
 */
export function buildTree(cwd: string, maxDepth: number = MAX_TREE_DEPTH): TreeEntry[] {
  const out: TreeEntry[] = [];
  const walk = (dir: string, depth: number, name: string): void => {
    if (out.length >= MAX_NODES) return;
    const dirs = listDirs(dir);
    out.push({ depth, name, children: dirs.length });
    if (depth >= maxDepth) return;
    for (const child of dirs.slice(0, MAX_CHILDREN)) {
      if (out.length >= MAX_NODES) return;
      walk(join(dir, child), depth + 1, child);
    }
  };
  walk(cwd, 0, ".");
  return out;
}

// ── the survey ───────────────────────────────────────────────────────────────

/**
 * Build the survey from pre-computed stamps. Pure code, zero model tokens: the
 * caller pays only the fs walk, and only when {@link surveyKey} changed.
 */
export function computeSurvey(cwd: string, stamps: readonly RepoStamp[], key: string): SurveyData {
  const repos: RepoSurvey[] = stamps.map((stamp) => {
    const manifest = readManifest(stamp.root);
    return {
      rel: stamp.rel,
      root: stamp.root,
      name: manifest.name,
      version: manifest.version,
      kind: manifest.kind,
      head: stamp.head,
      branch: stamp.branch,
      toolchain: detectToolchain(stamp.root, manifest),
    };
  });
  return {
    version: SURVEY_VERSION,
    cwd,
    key,
    generatedAt: Date.now(),
    repos,
    tree: buildTree(cwd),
  };
}
