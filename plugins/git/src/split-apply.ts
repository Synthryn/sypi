import { plural } from "@synthryn/sypi/sdk/host";
import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { GitError, git, run } from "./git.ts";
import { MAX_UNITS, checkPlan, groupPatch, parseFileDiff, type Group, type Unit } from "./split.ts";

const MAX_FILES = 200;
const FILE_BYTES = 400_000;
const DIFF = ["-U0", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
const L = "--literal-pathspecs";
const split = (text: string) => text.split("\0").filter(Boolean);

export interface Changes {
  readonly units: readonly Unit[];
  /** Digest of every file diff; a commit is refused if the working tree no longer matches it. */
  readonly digest: string;
}

/** Reads staged, unstaged and untracked changes relative to HEAD as hunk-level units. */
export async function readChanges(cwd: string): Promise<Changes> {
  const head = await run(cwd, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
  if (head.code !== 0) throw new GitError("Splitting needs a repository with at least one commit.");
  const [tracked, untracked] = await Promise.all([
    git(cwd, [L, "diff", "HEAD", "--name-only", "-z", "--no-renames"], { maxBytes: 1_000_000 }),
    git(cwd, [L, "ls-files", "--others", "--exclude-standard", "-z"], { maxBytes: 1_000_000 }),
  ]);
  const files = [...new Set([...split(tracked.stdout), ...split(untracked.stdout)])].toSorted();
  if (files.length > MAX_FILES)
    throw new GitError(
      `${files.length} files changed; split at most ${MAX_FILES} at a time (stage or stash some).`,
    );
  const units: Unit[] = [];
  const hash = createHash("sha256");
  const known = new Set(split(tracked.stdout));
  for (const path of files) {
    const ran = known.has(path)
      ? await run(cwd, [L, "diff", "HEAD", ...DIFF, "--", path], { maxBytes: FILE_BYTES })
      : await run(cwd, [L, "diff", "--no-index", ...DIFF, "--", "/dev/null", path], {
          maxBytes: FILE_BYTES,
        });
    if (ran.truncated)
      throw new GitError(`${path} is too large to split; commit it on its own first.`);
    if (ran.code > 1 || ran.stdout === "") continue;
    hash.update(`${path}\0${ran.stdout}\0`);
    units.push(...parseFileDiff(path, ran.stdout, units.length));
    if (units.length > MAX_UNITS)
      throw new GitError(`More than ${MAX_UNITS} separate changes; commit some first.`);
  }
  return { units, digest: hash.digest("hex") };
}

/**
 * Commits the groups in order through `git apply --cached` + `git commit`. The index starts at HEAD;
 * on any failure the commits made so far are removed and the index file is put back byte for byte.
 */
export async function commitGroups(
  cwd: string,
  changes: Changes,
  groups: readonly Group[],
): Promise<string[]> {
  checkPlan(changes.units, groups);
  const now = await readChanges(cwd);
  if (now.digest !== changes.digest)
    throw new GitError(
      "The working tree changed after the proposal; open Split into commits again.",
    );
  const start = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
  const file = (
    await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
  ).stdout.trim();
  const saved = await readFile(file);
  const subjects: string[] = [];
  const applied = new Set<number>();
  const branch = (await run(cwd, ["symbolic-ref", "-q", "HEAD"])).stdout.trim();
  let last = start;
  try {
    await git(cwd, ["read-tree", "HEAD"]);
    for (const group of groups) {
      const patch = groupPatch(changes.units, group, applied);
      const put = await run(
        cwd,
        [L, "apply", "--cached", "--unidiff-zero", "--whitespace=nowarn", "-"],
        {
          input: patch,
          maxBytes: 4000,
        },
      );
      if (put.code !== 0)
        throw new GitError(
          `git could not stage "${group.message.split("\n")[0]}": ${put.stderr.trim().slice(0, 600)}`,
        );
      // Hooks run as in a normal commit; --no-verify is never passed.
      const ran = await run(cwd, ["commit", "--cleanup=whitespace", "-F", "-"], {
        input: `${group.message.trim()}\n`,
        trusted: true,
        timeoutMs: 120_000,
        maxBytes: 16_000,
      });
      if (ran.code !== 0)
        throw new GitError(
          `git refused "${group.message.split("\n")[0]}": ${`${ran.stdout}${ran.stderr}`.trim().slice(0, 1500)}`,
        );
      group.units.forEach((id) => applied.add(id));
      subjects.push(group.message.trim().split("\n")[0] ?? "");
      const head = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
      // A hook that commits on top of ours must not be rewound with it.
      const parent = (await run(cwd, ["rev-parse", `${head}^`])).stdout.trim();
      if (parent !== last)
        throw new GitError(
          `HEAD moved while committing "${subjects.at(-1)}" (a hook added commits).`,
        );
      last = head;
    }
    return subjects;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    let outcome: string;
    try {
      const rewound = await rewind(cwd, start, last, branch);
      outcome = rewound.message(subjects.length);
      // Commits that stay need an index that matches them: the saved one would stage their reversal.
      const keep = !rewound.done && subjects.length > 0;
      if (keep && (await run(cwd, ["read-tree", "HEAD"])).code !== 0) {
        await restore(file, saved);
        outcome += " The index could not be reset to the new HEAD and was put back as before.";
      } else if (keep) {
        outcome +=
          " The index was reset to the new HEAD (files untouched), so a commit now does not undo them.";
      } else {
        await restore(file, saved);
      }
    } catch (inner) {
      await restore(file, saved);
      throw inner;
    }
    throw new GitError(`${reason}\n${outcome}`);
  }
}

async function restore(file: string, saved: Buffer): Promise<void> {
  await writeFile(`${file}.split`, saved);
  await rename(`${file}.split`, file);
}

const kept = (made: number) =>
  `Nothing was rewound: ${plural(made, "commit was", "commits were")} not undone and stay on the branch. Your files are untouched.`;

/** Moves HEAD back only if nothing but this run's own commits sit on it; otherwise says why it did not. */
async function rewind(
  cwd: string,
  start: string,
  last: string,
  branch: string,
): Promise<{ done: boolean; message: (made: number) => string }> {
  const now = (await run(cwd, ["symbolic-ref", "-q", "HEAD"])).stdout.trim();
  if (now !== branch)
    return {
      done: false,
      message: (made) =>
        `The checked-out branch changed meanwhile, so commits were not undone. ${kept(made)}`,
    };
  const moved = await run(cwd, ["update-ref", "-m", "split aborted", "HEAD", start, last]);
  if (moved.code !== 0)
    return {
      done: false,
      message: (made) =>
        `HEAD could not be moved back (it moved, or the ref is locked), so commits were not undone. ${kept(made)}`,
    };
  return {
    done: true,
    message: (made) =>
      `Nothing was kept: ${plural(made, "earlier commit was", "earlier commits were")} undone and the index is as before. Your files are untouched.`,
  };
}
