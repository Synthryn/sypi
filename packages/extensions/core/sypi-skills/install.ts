/**
 * sypi-skills/install — the skill importer + skills.sh/GitHub search.
 *
 * Discovers `SKILL.md` skills via SyPi's own `loadSkillsFromDir`, then copies
 * them into `~/.sypi/skills/`. Imported content is UNTRUSTED:
 * nothing here executes it — `git`/`gh` run only against the source URL, and
 * the copy is regular-files-only, name-sanitized, and bounded (file-count +
 * byte caps), so a hostile skill can't traverse out of its target dir or
 * exhaust the disk. The caller shows a preview and gates on confirm first.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ExecOptions,
  type ExecResult,
  getAgentDir,
  loadSkillsFromDir,
  type Skill,
} from "@synthryn/sypi-coding-agent/extension-api";

/** The command-runner seam (`ExtensionAPI.exec` in production, a fake in tests). */
export type ExecFn = (
  command: string,
  args: string[],
  options?: ExecOptions,
) => Promise<ExecResult>;

/** One importable skill: a `SKILL.md`-bearing dir plus its parsed metadata. */
export interface DiscoveredSkill {
  /** Skill name (frontmatter `name`, else the dir name). */
  name: string;
  /** Frontmatter `description` (empty when absent). */
  description: string;
  /** The skill root dir to copy (the dir containing SKILL.md). */
  dir: string;
}

export interface SypiSkill {
  skill: Skill;
  source: "user" | "project";
}

/** Copy caps — a skill is a handful of small files, never a whole repo. */
const MAX_FILES = 200;
const MAX_BYTES = 5 * 1024 * 1024;

/** Expand a leading `~` to the home dir (the one shell-ism `ctx.ui.input` won't). */
export function expandHome(input: string): string {
  const s = input.trim();
  if (s === "~") return homedir();
  if (s.startsWith("~/")) return join(homedir(), s.slice(2));
  return s;
}

/**
 * A filesystem-safe, collision-safe skill name, or undefined when the name
 * cannot be made safe (empty, `.`/`..`, or a path separator). `basename` strips
 * any directory component a hostile frontmatter `name` tried to smuggle in.
 */
export function sanitizeSkillName(name: string): string | undefined {
  const base = basename(name.trim());
  if (base === "" || base === "." || base === "..") return undefined;
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) return undefined;
  return base;
}

/**
 * Discover every standard skill under a local path via SyPi's own loader.
 * Only `SKILL.md`-rooted skills are importable (loose `.md` files share a
 * parent dir with no self-contained root to copy), so those are dropped.
 */
export function discoverSkills(rootPath: string): DiscoveredSkill[] {
  if (!existsSync(rootPath)) return [];
  let dir = rootPath;
  try {
    if (statSync(rootPath).isFile()) dir = dirname(rootPath);
  } catch {
    return [];
  }
  const { skills } = loadSkillsFromDir({ dir, source: "import" });
  return skills
    .filter((skill) => basename(skill.filePath) === "SKILL.md")
    .map((skill) => ({ name: skill.name, description: skill.description, dir: skill.baseDir }));
}

/**
 * Recursively copy a skill dir into `destDir`, regular-files-only. Symlinks
 * are never followed, each destination is re-checked to sit inside `destDir`,
 * and file-count/byte caps abort a runaway source.
 */
function copySkillDir(srcDir: string, destDir: string): number {
  const destRoot = resolve(destDir);
  let files = 0;
  let bytes = 0;
  const walk = (relDir: string): void => {
    for (const entry of readdirSync(join(srcDir, relDir), { withFileTypes: true })) {
      const rel = relDir === "" ? entry.name : join(relDir, entry.name);
      const srcPath = join(srcDir, rel);
      const destPath = join(destDir, rel);
      const resolved = resolve(destPath);
      if (resolved !== destRoot && !resolved.startsWith(destRoot + sep)) {
        throw new Error("refused a path outside the skill target");
      }
      const stat = lstatSync(srcPath);
      if (stat.isSymbolicLink()) continue; // never copy or follow a symlink
      if (stat.isDirectory()) {
        mkdirSync(destPath, { recursive: true });
        walk(rel);
        continue;
      }
      if (!stat.isFile()) continue;
      files += 1;
      bytes += stat.size;
      if (files > MAX_FILES || bytes > MAX_BYTES) {
        throw new Error("skill exceeds the size limit");
      }
      copyFileSync(srcPath, destPath);
    }
  };
  mkdirSync(destDir, { recursive: true });
  walk("");
  return files;
}

/** The outcome of installing one skill. */
export interface InstallResult {
  name: string;
  target: string;
  files: number;
}

/**
 * Install one discovered skill into `skillsRoot`, overwriting a same-named skill
 * (this is also the update path). Throws when the name cannot be made safe.
 *
 * The replacement is recoverable at every step: the new copy is built beside
 * the target, an existing install is moved aside rather than deleted (deleting
 * first would leave nothing behind when the rename then fails cross-device or
 * on EPERM), and the old copy is dropped only once the new one is in place.
 * If it cannot be put back, its location is named in the error rather than
 * silently lost.
 */
export function installSkill(skill: DiscoveredSkill, skillsRoot: string): InstallResult {
  const safe = sanitizeSkillName(skill.name);
  if (safe === undefined) throw new Error(`unsafe skill name "${skill.name}"`);
  const target = join(skillsRoot, safe);
  mkdirSync(skillsRoot, { recursive: true });
  const stage = mkdtempSync(join(resolve(skillsRoot), `.sypi-${safe}-`));
  let files: number;
  try {
    files = copySkillDir(skill.dir, stage);
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  // The previous install moves into a fresh holder dir, so its destination
  // path cannot already exist and the move cannot merge into anything.
  const holder = existsSync(target)
    ? mkdtempSync(join(resolve(skillsRoot), `.sypi-prev-${safe}-`))
    : undefined;
  const backup = holder === undefined ? undefined : join(holder, "previous");
  try {
    if (backup !== undefined) renameSync(target, backup);
    renameSync(stage, target);
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    if (backup !== undefined && !existsSync(target)) {
      try {
        renameSync(backup, target);
      } catch {
        const detail = error instanceof Error ? error.message : "install failed";
        throw new Error(`${detail}; previous "${safe}" preserved at ${backup}`);
      }
    }
    if (holder !== undefined) rmSync(holder, { recursive: true, force: true });
    throw error;
  }
  if (holder !== undefined) rmSync(holder, { recursive: true, force: true });
  return { name: safe, target, files };
}

/**
 * The trust-gate preview: exactly what will be written, and from an untrusted
 * source. Shown before any file is touched (the confirm is the gate).
 */
export function installPreview(discovered: readonly DiscoveredSkill[], skillsRoot: string): string {
  const lines = [
    "warning: skills can be malicious — only install skills from sources you trust",
    "review the skill files before enabling them",
    "",
    "these skills will be written from an untrusted source:",
    "",
  ];
  for (const skill of discovered) {
    const safe = sanitizeSkillName(skill.name) ?? skill.name;
    lines.push(`  ${safe} — ${skill.description === "" ? "(no description)" : skill.description}`);
    lines.push(`    into ${join(skillsRoot, safe)}`);
  }
  lines.push("", "nothing in a skill runs on install — install these?");
  return lines.join("\n");
}

// ── GitHub source resolution ─────────────────────────────────────────

/**
 * Seed this package's bundled `skills/` tree into the user skills root,
 * absent-only: an existing target is a user-owned skill and is never
 * overwritten. A skill dir is seeded whole — SKILL.md plus any companion
 * files (the create-extension skill's template/) — through the same bounded
 * copy the installer uses. Returns the names seeded by this call.
 */
export function seedBundledSkills(agentDir: string): { seeded: string[] } {
  const bundledRoot = join(fileURLToPath(new URL(".", import.meta.url)), "skills");
  if (!existsSync(bundledRoot)) return { seeded: [] };
  const seeded: string[] = [];
  for (const entry of readdirSync(bundledRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = join(bundledRoot, entry.name);
    if (!existsSync(join(skillDir, "SKILL.md"))) continue;
    const safe = sanitizeSkillName(entry.name);
    if (safe === undefined) continue;
    const target = join(agentDir, "skills", safe);
    if (existsSync(join(target, "SKILL.md"))) continue;
    copySkillDir(skillDir, target);
    seeded.push(safe);
  }
  return { seeded };
}

/** A parsed GitHub source: enough to clone the repo (and narrow to a subpath). */
export interface GitHubSpec {
  owner: string;
  repo: string;
  ref: string | undefined;
  subpath: string | undefined;
  cloneUrl: string;
}

/**
 * Parse a GitHub source into a clone spec, or undefined when it is not one.
 * Accepts `owner/repo`, `github.com/owner/repo`, an `https://` or `git@` URL,
 * and an optional `/tree/<ref>/<subpath>` selecting a branch and directory.
 */
export function parseGitHubUrl(input: string): GitHubSpec | undefined {
  const s = input.trim();
  const full =
    /^(?:https?:\/\/github\.com\/|git@github\.com:|github\.com\/)([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/tree\/([^/]+)(?:\/(.+))?)?$/.exec(
      s,
    );
  const bare = full === null ? /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(s) : null;
  const match = full ?? bare;
  if (match === null) return undefined;
  const owner = match[1];
  const repo = match[2];
  if (owner === undefined || repo === undefined) return undefined;
  return {
    owner,
    repo,
    ref: match[3],
    subpath: match[4],
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
  };
}

/** The result of cloning: the dir to discover skills under, or an error. */
export interface CloneResult {
  ok: boolean;
  dir: string;
  error?: string;
}

/**
 * Shallow-clone a GitHub spec into `destDir` via `git`, honoring a `ref` branch
 * and narrowing to a `subpath`. The subpath is confined to `destDir` — a `..`
 * component is refused, so a crafted source can't point discovery outside it.
 */
export async function cloneRepo(
  spec: GitHubSpec,
  destDir: string,
  exec: ExecFn,
): Promise<CloneResult> {
  const args = ["clone", "--depth", "1"];
  if (spec.ref !== undefined) args.push("--branch", spec.ref);
  args.push(spec.cloneUrl, destDir);
  let res: ExecResult;
  try {
    res = await exec("git", args, { timeout: 60_000 });
  } catch (error) {
    return {
      ok: false,
      dir: destDir,
      error: error instanceof Error ? error.message : "git failed",
    };
  }
  if (res.code !== 0) {
    return { ok: false, dir: destDir, error: res.stderr.trim() || "git clone failed" };
  }
  if (spec.subpath === undefined) return { ok: true, dir: destDir };
  const dir = join(destDir, spec.subpath);
  const root = resolve(destDir);
  if (resolve(dir) !== root && !resolve(dir).startsWith(root + sep)) {
    return { ok: false, dir: destDir, error: "subpath escapes the repo" };
  }
  return { ok: true, dir };
}

// ── skills.sh/GitHub search ─────────────────────────────────────────

/** One search hit. */
export interface RepoHit {
  fullName: string;
  description: string;
}

/** Search outcome: the hits, plus a diagnostic when the search could not run. */
export interface SearchResult {
  hits: RepoHit[];
  error?: string;
}

/** A registry result that can be installed from a GitHub source. */
export interface SkillSearchHit {
  id: string;
  name: string;
  repository: string;
  description: string;
  installSource: string;
  skillName?: string;
  installs?: number;
  registryUrl?: string;
  provider: "skills.sh" | "github";
}

/** Search outcome across the skills.sh registry and GitHub fallback. */
export interface SkillSearchResult {
  hits: SkillSearchHit[];
  provider?: "skills.sh" | "github";
  error?: string;
}

/** Is the `gh` CLI available? (feature-detect; a throw/non-zero reads as no.) */
async function hasGh(exec: ExecFn): Promise<boolean> {
  try {
    return (await exec("gh", ["--version"], { timeout: 5_000 })).code === 0;
  } catch {
    return false;
  }
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function parseSkillsShHits(payload: unknown): SkillSearchHit[] {
  const recordPayload = toRecord(payload);
  const data = recordPayload?.["skills"] ?? recordPayload?.["data"];
  if (!Array.isArray(data)) return [];
  const hits: SkillSearchHit[] = [];
  for (const item of data) {
    const record = toRecord(item);
    if (record === undefined) continue;
    const id = str(record["id"]);
    const name = str(record["name"]);
    const repository = str(record["source"]);
    const slug = str(record["slug"]) || str(record["skillId"]);
    const installSource = str(record["installUrl"]) || repository;
    const sourceType = str(record["sourceType"]);
    if (
      id === "" ||
      repository === "" ||
      slug === "" ||
      installSource === "" ||
      (sourceType !== "" && sourceType !== "github") ||
      parseGitHubUrl(installSource) === undefined
    ) {
      continue;
    }
    const displayName = name === "" ? slug : name;
    const registryUrl = str(record["url"]) || `https://skills.sh/${id}`;
    const installs = nonNegativeInteger(record["installs"]);
    hits.push({
      id,
      name: displayName,
      repository,
      description: str(record["description"]),
      installSource,
      skillName: slug,
      ...(installs === undefined ? {} : { installs }),
      ...(registryUrl === "" ? {} : { registryUrl }),
      provider: "skills.sh",
    });
  }
  return hits;
}

/** Search the public skills.sh registry for installable GitHub-backed skills. */
export async function searchSkillsSh(
  query: string,
  fetchImpl?: typeof fetch,
): Promise<{ hits: SkillSearchHit[]; error?: string }> {
  const term = query.trim();
  if (term === "") return { hits: [], error: "empty query" };
  const doFetch = fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (doFetch === undefined) return { hits: [], error: "no fetch available" };
  try {
    const url = `https://skills.sh/api/search?q=${encodeURIComponent(term)}&limit=20`;
    const resp = await doFetch(url, {
      headers: { Accept: "application/json", "User-Agent": "sypi" },
    });
    if (!resp.ok) return { hits: [], error: `skills.sh search http ${resp.status}` };
    return { hits: parseSkillsShHits(await resp.json()) };
  } catch (error) {
    return { hits: [], error: error instanceof Error ? error.message : "search failed" };
  }
}

/** Parse `gh search repos --json fullName,description` output into hits. */
function parseGhHits(stdout: string): RepoHit[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const hits: RepoHit[] = [];
  for (const item of parsed) {
    const record = toRecord(item);
    if (record === undefined) continue;
    const fullName = str(record["fullName"]);
    if (fullName !== "") hits.push({ fullName, description: str(record["description"]) });
  }
  return hits;
}

/** Parse the GitHub search REST payload (`{ items: [{ full_name, description }] }`). */
function parseApiHits(payload: unknown): RepoHit[] {
  const items = toRecord(payload)?.["items"];
  if (!Array.isArray(items)) return [];
  const hits: RepoHit[] = [];
  for (const item of items) {
    const record = toRecord(item);
    if (record === undefined) continue;
    const fullName = str(record["full_name"]);
    if (fullName !== "") hits.push({ fullName, description: str(record["description"]) });
  }
  return hits;
}

/**
 * Search GitHub for repos matching `query`, preferring the `gh` CLI and
 * falling back to the public search API. Degrades gracefully: a missing `gh`,
 * offline API, or non-2xx response returns a diagnostic rather than throwing.
 */
export async function searchGitHub(
  query: string,
  exec: ExecFn,
  fetchImpl?: typeof fetch,
): Promise<SearchResult> {
  const term = query.trim();
  if (term === "") return { hits: [], error: "empty query" };
  if (await hasGh(exec)) {
    try {
      const res = await exec(
        "gh",
        ["search", "repos", term, "--limit", "20", "--json", "fullName,description"],
        { timeout: 20_000 },
      );
      if (res.code === 0) return { hits: parseGhHits(res.stdout) };
    } catch {
      // fall through to the API path
    }
  }
  const doFetch = fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (doFetch === undefined) return { hits: [], error: "no gh CLI and no fetch available" };
  try {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(term)}&per_page=20`;
    const resp = await doFetch(url, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "sypi" },
    });
    if (!resp.ok) return { hits: [], error: `github search http ${resp.status}` };
    return { hits: parseApiHits(await resp.json()) };
  } catch (error) {
    return { hits: [], error: error instanceof Error ? error.message : "search failed" };
  }
}

function githubSearchHits(hits: readonly RepoHit[]): SkillSearchHit[] {
  return hits.map((hit) => ({
    id: hit.fullName,
    name: hit.fullName,
    repository: hit.fullName,
    description: hit.description,
    installSource: hit.fullName,
    provider: "github",
  }));
}

/** Search skills.sh first, falling back to GitHub when the registry is unavailable or empty. */
export async function searchSkills(
  query: string,
  exec: ExecFn,
  fetchImpl?: typeof fetch,
): Promise<SkillSearchResult> {
  const registry = await searchSkillsSh(query, fetchImpl);
  if (registry.error === undefined && registry.hits.length > 0) {
    return { hits: registry.hits, provider: "skills.sh" };
  }

  const github = await searchGitHub(query, exec, fetchImpl);
  if (github.error === undefined && github.hits.length > 0) {
    return { hits: githubSearchHits(github.hits), provider: "github" };
  }

  if (registry.error === undefined && github.error === undefined) {
    return { hits: [], provider: "skills.sh" };
  }
  const errors = [
    registry.error === undefined ? undefined : `skills.sh: ${registry.error}`,
    github.error === undefined ? undefined : `github: ${github.error}`,
  ].filter((error): error is string => error !== undefined);
  return { hits: [], error: errors.join("; ") || "search failed" };
}

/** Format a registry install count without depending on the user's locale. */
export function formatInstallCount(installs: number | undefined): string {
  if (installs === undefined) return "install count unavailable";
  return `${String(installs).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} installs`;
}

// ── install-origin memory (drives one-key update) ────────────────────

/** Where each installed skill came from, so `update` can re-fetch it. */
function originsPath(): string {
  return join(getAgentDir(), "skill-origins.json");
}

/** The `name -> source` origin map (empty when missing or corrupt). */
export function readOrigins(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(originsPath(), "utf8"));
    const record = toRecord(parsed);
    if (record === undefined) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember where a skill was installed from (best-effort; a write failure is non-fatal). */
export function recordOrigin(name: string, source: string): void {
  const origins = readOrigins();
  origins[name] = source;
  try {
    mkdirSync(getAgentDir(), { recursive: true });
    writeFileSync(originsPath(), `${JSON.stringify(origins, null, 2)}\n`);
  } catch {
    // origin memory is a convenience; update still works by re-entering the source
  }
}
