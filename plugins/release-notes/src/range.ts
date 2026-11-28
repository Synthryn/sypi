import type { Configuration } from "./config.ts";
import { parseCommit, pullRequestMerge, type Commit, type Raw } from "./commits.ts";
import { GitError, isRevision, run } from "./git.ts";
import { compareSemver, semverOf, type Semver } from "./semver.ts";

export interface Tag {
  readonly name: string;
  readonly commit: string;
  readonly version: Semver;
}

export interface Range {
  /** Exclusive start (a revision), or undefined for the whole history up to `to`. */
  readonly from: string | undefined;
  readonly to: string;
  /** The tag the range ends at, when it is a release; undefined for an untagged range. */
  readonly toTag: Tag | undefined;
  /** The version the commits are measured against. */
  readonly base: Semver | undefined;
  /** The date the range ends: the commit's date. */
  readonly endDate: string;
  /** How the range reads in the panel, e.g. `v1.2.0..HEAD`. */
  readonly label: string;
}

const MAX_PR_MERGES = 100;

async function rev(ws: string, name: string): Promise<string> {
  if (!isRevision(name)) throw new GitError(`"${name}" is not a revision.`);
  const out = await run(ws, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
  if (out.code !== 0) throw new GitError(`"${name}" is not a commit in this repository.`);
  return out.stdout.trim();
}

/** Version tags reachable from `merged`, newest version first. */
export async function listTags(ws: string, merged: string, config: Configuration): Promise<Tag[]> {
  const out = await run(ws, [
    "for-each-ref",
    "--merged",
    merged,
    "--format=%(refname:strip=2)%1f%(objectname)%1f%(*objectname)",
    "refs/tags",
  ]);
  const pattern = new RegExp(config.tagPattern, "u");
  const tags: Tag[] = [];
  for (const line of out.stdout.split("\n")) {
    const [name = "", object = "", peeled = ""] = line.split("\x1f");
    const version = semverOf(name);
    if (name !== "" && version && pattern.test(name))
      tags.push({ name, commit: peeled === "" ? object : peeled, version });
  }
  return tags.toSorted((a, b) => compareSemver(b.version, a.version));
}

/**
 * `from..to`, `from` (to HEAD) or nothing. Nothing = the commits since the newest release tag, or, when
 * HEAD is itself that tag, the commits since the one before it.
 */
export async function resolveRange(
  ws: string,
  argument: string,
  config: Configuration,
): Promise<Range> {
  const inside = await run(ws, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.code !== 0 || inside.stdout.trim() !== "true")
    throw new GitError("This folder is not inside a git repository.");
  const arg = argument.trim();
  if (arg.includes("...") || arg.split("..").length > 2 || arg.startsWith(".."))
    throw new GitError("Use /release-notes [from..to].");
  const [fromArg = "", toArg = ""] = arg.split("..");
  const head = await run(ws, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0 && toArg === "") throw new GitError("This repository has no commits yet.");
  const to = toArg === "" ? "HEAD" : toArg;
  const toSha = await rev(ws, to);
  const tags = await listTags(ws, toSha, config);
  const toTagByCommit = tags.find((tag) => tag.commit === toSha);
  let from: string | undefined;
  let fromTag: Tag | undefined;
  let toTag: Tag | undefined = toTagByCommit;
  if (fromArg !== "") {
    from = await rev(ws, fromArg);
    fromTag = tags.find((tag) => tag.commit === from);
  } else if (toTagByCommit) {
    // Notes for a release: since the release before it.
    fromTag = tags.find((tag) => tag.commit !== toTagByCommit.commit);
    from = fromTag?.commit;
  } else {
    fromTag = tags[0];
    from = fromTag?.commit;
    toTag = undefined;
  }
  const date = await run(ws, ["log", "-1", "--format=%cs", toSha]);
  return {
    from,
    to: toSha,
    toTag,
    base: fromTag?.version ?? (fromArg === "" ? undefined : semverOf(fromArg)),
    endDate: date.stdout.trim(),
    label: `${fromTag?.name ?? (from === undefined ? "the first commit" : fromArg || from.slice(0, 7))}..${toTag?.name ?? to}`,
  };
}

export interface Read {
  readonly commits: readonly Commit[];
  /** True when the history held more than `maxCommits` commits. */
  readonly truncated: boolean;
}

/** The commits in the range, oldest first; a pull request merge stands for the branch it merged. */
export async function readCommits(ws: string, range: Range, config: Configuration): Promise<Read> {
  const out = await run(
    ws,
    [
      "log",
      "--reverse",
      "--no-color",
      "--topo-order",
      `-n${config.maxCommits + 1}`,
      "--format=%H%x1f%P%x1f%an%x1f%s%x1f%b%x1e",
      range.from === undefined ? range.to : `${range.from}..${range.to}`,
    ],
    30_000,
  );
  if (out.code !== 0) throw new GitError("git log failed.");
  const records = out.stdout
    .split("\x1e")
    .map((record) => record.replace(/^\n/u, ""))
    .filter((record) => record !== "");
  // `-n` keeps the newest max+1 and `--reverse` then lists them oldest first, so the extra one leads.
  const truncated = records.length > config.maxCommits;
  const kept = truncated ? records.slice(1) : records;
  const raws = kept.map((record) => {
    const [hash = "", parents = "", author = "", subject = "", body = ""] = record.split("\x1f");
    const list = parents.split(" ").filter((p) => p !== "");
    return { raw: { hash, parents: list.length, author, subject, body } satisfies Raw, list };
  });
  const covered = new Set<string>();
  let merges = 0;
  for (const { raw, list } of raws) {
    if (!pullRequestMerge(raw) || merges++ >= MAX_PR_MERGES) continue;
    const [first, second] = list;
    if (first === undefined || second === undefined) continue;
    const branch = await run(ws, ["rev-list", `${first}..${second}`]);
    for (const hash of branch.stdout.split("\n")) if (hash !== "") covered.add(hash);
  }
  const commits = raws.flatMap(({ raw }): Commit[] => {
    if (covered.has(raw.hash)) return [];
    if (raw.parents < 2) return [parseCommit(raw)];
    const pr = pullRequestMerge(raw);
    return pr ? [parseCommit(raw, pr)] : [];
  });
  return { commits, truncated };
}
