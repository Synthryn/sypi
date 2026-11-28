import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { readAllowlist } from "./allow.ts";
import type { Configuration, Source } from "./config.ts";
import { detect, rank, type Finding, type Line } from "./detect.ts";

export interface Scan {
  /** Not allowlisted, at or above `minSeverity`; worst first. */
  readonly findings: readonly Finding[];
  /** Findings the allowlist silenced. */
  readonly allowed: number;
  readonly files: number;
  readonly commits: number;
  readonly git: boolean;
  /** What the scan could not cover, in words. */
  readonly notes: readonly string[];
  readonly source: Source;
}

/** `*` patterns for names and paths. */
export function matcher(patterns: readonly string[]): (text: string) => boolean {
  const res = patterns.map(
    (pattern) =>
      new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/gu, "\\$&").replace(/\*/gu, ".*")}$`, "u"),
  );
  return (text) => res.some((re) => re.test(text));
}

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };

function git(workspace: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd: workspace,
      timeout: 15000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: GIT_ENV,
    }).toString("utf8");
  } catch {
    return undefined;
  }
}

/** Files git would track (tracked and untracked, never the ignored ones), or undefined outside a repository. */
function listed(workspace: string): string[] | undefined {
  const out = git(workspace, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return out === undefined ? undefined : [...new Set(out.split("\0").filter(Boolean))];
}

/** Outside git: a plain walk, never through links, skipping the `ignore` names. */
function walk(workspace: string, config: Configuration): string[] {
  const skip = matcher(config.ignore);
  const paths: string[] = [];
  const visit = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(workspace, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      if (paths.length >= config.maxFiles) return;
      if (skip(entry.name)) continue;
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth < 12) visit(path, depth + 1);
      } else if (entry.isFile()) paths.push(path);
    }
  };
  visit("", 0);
  return paths;
}

const toLines = (text: string): Line[] =>
  text.split(/\r?\n/u).map((line, at) => ({ n: at + 1, text: line }));

/** The text of a file, or why it was left out. */
function load(workspace: string, path: string, config: Configuration): Line[] | undefined {
  try {
    const file = join(workspace, path);
    const info = statSync(file);
    if (!info.isFile() || info.size > config.maxFileKiB * 1024) return undefined;
    const bytes = readFileSync(file);
    if (bytes.subarray(0, 8000).includes(0)) return undefined;
    return toLines(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Findings in the added lines of the last `config.historyCommits` commits. */
function history(
  workspace: string,
  config: Configuration,
  skipFile: (path: string) => boolean,
): { findings: Finding[]; commits: number; note: string | undefined } {
  const run = spawnSync(
    "git",
    [
      "-c",
      "core.quotepath=off",
      "log",
      `-n${config.historyCommits}`,
      "--no-merges",
      "-p",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      "--diff-filter=AM",
      "--relative",
      "--format=%x01%H",
    ],
    {
      cwd: workspace,
      timeout: 30000,
      maxBuffer: config.historyMaxMiB * 1024 * 1024,
      encoding: "utf8",
      env: GIT_ENV,
    },
  );
  if (run.stdout === undefined || run.stdout === null || (run.status !== 0 && !run.error))
    return { findings: [], commits: 0, note: "git history could not be read" };
  const cut = run.error !== undefined;
  const lines = run.stdout.split("\n");
  if (cut) lines.pop();
  const findings: Finding[] = [];
  let commits = 0;
  let commit = "";
  let path: string | undefined;
  let added: Line[] = [];
  let next = 0;
  const flush = () => {
    if (path !== undefined && added.length > 0)
      findings.push(...detect(path, added, config, commit.slice(0, 8)));
    added = [];
  };
  for (const line of lines) {
    if (line.startsWith("\x01")) {
      flush();
      path = undefined;
      commit = line.slice(1);
      commits++;
    } else if (line.startsWith("+++ ")) {
      flush();
      const name = line.startsWith("+++ b/") ? line.slice(6) : undefined;
      path = name !== undefined && !skipFile(name) ? name : undefined;
    } else if (line.startsWith("@@")) {
      flush();
      next = Number(/\+(\d+)/u.exec(line)?.[1] ?? "0");
    } else if (line.startsWith("+") && path !== undefined)
      added.push({ n: next++, text: line.slice(1) });
  }
  flush();
  return {
    findings,
    commits,
    note: cut ? `git history was cut at ${config.historyMaxMiB} MiB (a setting)` : undefined,
  };
}

const WORST_FIRST = (a: Finding, b: Finding) =>
  rank(b.severity) - rank(a.severity) ||
  (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
  a.line - b.line;

export class Scanner {
  private cache: { config: Configuration; source: Source; at: number; scan: Scan } | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  private scanFiles(paths: readonly string[], config: Configuration) {
    const skipFile = fileSkipper(config);
    const findings: Finding[] = [];
    let files = 0;
    const notes: string[] = [];
    for (const path of paths) {
      if (skipFile(path)) continue;
      if (files >= config.maxFiles) {
        notes.push(`stopped after ${config.maxFiles} files (a setting)`);
        break;
      }
      const lines = load(this.workspace, path, config);
      if (lines === undefined) continue;
      files++;
      findings.push(...detect(path, lines, config));
    }
    return { findings, files, notes };
  }

  /** Splits findings into the ones to show and a count of the allowlisted. */
  private finish(
    found: readonly Finding[],
    base: Omit<Scan, "findings" | "allowed" | "notes"> & { notes: string[] },
  ): Scan {
    const list = readAllowlist(this.workspace);
    if (list.error) base.notes.push(list.error);
    const quiet = new Set(list.entries.map((entry) => entry.fingerprint));
    const seen = new Set<string>();
    const shown = found.filter((finding) => {
      // The same secret in the same file shows once, in its newest place.
      const key = `${finding.fingerprint}\0${finding.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const open = shown.filter((finding) => !quiet.has(finding.fingerprint));
    return {
      ...base,
      findings: open.toSorted(WORST_FIRST),
      allowed: shown.length - open.length,
    };
  }

  scan(config: Configuration, source: Source, force = false): Scan {
    const cached = this.cache;
    if (
      !force &&
      cached &&
      cached.config === config &&
      cached.source === source &&
      this.clock() - cached.at < config.scanSeconds * 1000
    )
      return cached.scan;
    const paths = listed(this.workspace);
    const tree = this.scanFiles(paths ?? walk(this.workspace, config), config);
    const notes = [...tree.notes];
    let found = tree.findings;
    let commits = 0;
    if (source === "history") {
      if (paths === undefined) notes.push("not a git repository: there is no history to scan");
      else {
        const past = history(this.workspace, config, fileSkipper(config));
        // The tree's own findings come first, so a secret still in a file shows there, not as an old commit.
        found = [...found, ...past.findings];
        commits = past.commits;
        if (past.note) notes.push(past.note);
      }
    }
    const scan = this.finish(found, {
      files: tree.files,
      commits,
      git: paths !== undefined,
      notes,
      source,
    });
    this.cache = { config, source, at: this.clock(), scan };
    return scan;
  }

  /** Findings in the files git sees as changed or new (what an agent just wrote); none outside git. */
  changed(config: Configuration): readonly Finding[] {
    const out = git(this.workspace, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    if (out === undefined) return [];
    // Status paths are relative to the repository root, the scan's to the workspace.
    const prefix = git(this.workspace, ["rev-parse", "--show-prefix"])?.trim() ?? "";
    const parts = out.split("\0").filter(Boolean);
    const paths: string[] = [];
    for (let at = 0; at < parts.length; at++) {
      const entry = parts[at] ?? "";
      if (entry[0] === "R" || entry[0] === "C") at++;
      const path = entry.slice(3);
      if (!entry.slice(0, 2).includes("D") && path.startsWith(prefix))
        paths.push(path.slice(prefix.length));
    }
    const { findings } = this.scanFiles(paths, config);
    return this.finish(findings, {
      files: paths.length,
      commits: 0,
      git: true,
      notes: [],
      source: "tree",
    }).findings;
  }
}

function fileSkipper(config: Configuration): (path: string) => boolean {
  const skip = matcher(config.ignoreFiles);
  const dirs = matcher(config.ignore);
  return (path) =>
    skip(path) ||
    skip(basename(path)) ||
    path
      .split("/")
      .slice(0, -1)
      .some((dir) => dirs(dir));
}
