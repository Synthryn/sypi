import type { Configuration } from "./config.ts";
import { safeGit } from "@synthryn/sypi/sdk/process";
import { exec, findProgram, programEnv } from "./exec.ts";
import { Refusal, runs, uncoveredSet, zero, type FileCoverage, type Stats } from "./model.ts";

/** Lines a change added, per workspace file; `all` is a file git does not track yet. */
export type Changes = Map<string, Set<number> | "all">;

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u;

export function parseDiff(text: string): Changes {
  const changes: Changes = new Map();
  let file: Set<number> | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ ")) {
      const name = line.slice(4).replace(/^"|"$/gu, "");
      file = undefined;
      if (name !== "/dev/null") {
        file = new Set();
        changes.set(name.replace(/^b\//u, ""), file);
      }
      continue;
    }
    const m = HUNK.exec(line);
    if (!m || !file) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let at = start; at < start + count; at++) file.add(at);
  }
  return changes;
}

export interface Changed {
  readonly base: string;
  readonly changes: Changes;
}

/** The changes of the working tree against the base, found with git (a refusal when git cannot say). */
export async function changed(root: string, config: Configuration): Promise<Changed> {
  const git = findProgram("git", config, root);
  if (!git)
    throw new Refusal("git was not found, so there is no diff coverage. Set `path` to its folder.");
  const env = programEnv(config, root);
  const run = async (...args: string[]) => {
    const safe = await safeGit(root, ["-c", "core.quotepath=off", ...args], { env }).catch(() => {
      throw new Refusal("git could not read the workspace settings, so there is no diff coverage.");
    });
    return exec([git, ...safe.args], {
      cwd: root,
      env: safe.env,
      timeoutMs: 20000,
      maxBytes: 8_000_000,
    });
  };
  const head = await run("rev-parse", "--verify", "HEAD");
  if (head.code !== 0)
    throw new Refusal(
      "The workspace is not a git checkout with a commit, so there is no diff coverage.",
    );
  let base = "HEAD";
  let point = "HEAD";
  const refs =
    config.diffBase === "auto"
      ? ["@{upstream}", "origin/main", "origin/master", "main", "master"]
      : [config.diffBase];
  for (const ref of refs) {
    const found = await run("merge-base", "HEAD", ref);
    if (found.code === 0 && found.stdout.trim() !== "") {
      base = ref;
      point = found.stdout.trim();
      break;
    }
    if (config.diffBase !== "auto")
      throw new Refusal(`Cannot find the base ${config.diffBase} in this repository.`);
  }
  const diff = await run(
    "diff",
    "--relative",
    "--unified=0",
    "--no-color",
    "--no-renames",
    point,
    "--",
  );
  if (diff.code !== 0) throw new Refusal(`git diff failed: ${diff.stderr.trim().slice(0, 200)}`);
  const changes = parseDiff(diff.stdout);
  const fresh = await run("ls-files", "--others", "--exclude-standard");
  for (const name of fresh.stdout.split("\n"))
    if (name !== "" && !changes.has(name)) changes.set(name, "all");
  return { base, changes };
}

interface DiffFile {
  readonly path: string;
  /** Changed lines the report measures, and how many of them ran. */
  readonly stats: Stats;
  readonly ranges: [number, number][];
}

export interface DiffCoverage {
  readonly base: string;
  readonly total: Stats;
  readonly files: readonly DiffFile[];
  /** Changed files the report has no entry for. */
  readonly unmeasured: readonly string[];
}

export function diffCoverage(done: Changed, files: readonly FileCoverage[]): DiffCoverage {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const total = zero();
  const out: DiffFile[] = [];
  const unmeasured: string[] = [];
  for (const [path, lines] of done.changes) {
    const file = byPath.get(path);
    if (!file) {
      unmeasured.push(path);
      continue;
    }
    const stats = zero();
    const missed = new Set<number>();
    const unseen = uncoveredSet(file);
    for (const [line, hits] of file.lines) {
      if (lines !== "all" && !lines.has(line)) continue;
      stats.total++;
      if (hits > 0) stats.covered++;
      else if (unseen.has(line)) missed.add(line);
    }
    if (stats.total === 0) continue;
    total.total += stats.total;
    total.covered += stats.covered;
    out.push({ path, stats, ranges: runs(file, missed) });
  }
  return { base: done.base, total, files: out, unmeasured: unmeasured.toSorted() };
}
