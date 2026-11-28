import { git, GitError, revision, run } from "../../git/src/git.ts";
import type { Configuration } from "./config.ts";

export const ACTIONS = ["checkout", "cherry-pick", "revert"] as const;
export type Action = (typeof ACTIONS)[number];

export interface Outcome {
  readonly ok: boolean;
  readonly exitCode: number | null;
  /** A conflicting cherry-pick or revert was stopped and undone. */
  readonly aborted: boolean;
  /** git's own words, the end of them when long. */
  readonly text: string;
}

const OUTPUT_BYTES = 64_000;
const TEXT_CHARS = 5500;
const TIMEOUT_MS = 60_000;

/** The full hash of the commit a name or hash stands for; a tag is followed to its commit. */
export async function resolveCommit(cwd: string, name: string): Promise<string> {
  const ran = await run(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${revision(name, "commit")}^{commit}`,
  ]);
  const hash = ran.stdout.trim();
  if (ran.code !== 0 || hash === "") throw new GitError(`No commit ${name} in this repository.`);
  return hash;
}

/** A new local branch at a commit; the working tree and HEAD stay where they are. */
export async function createBranch(cwd: string, name: string, commit: string): Promise<string> {
  if (name.trim() === "" || name.length > 200 || name !== name.trim())
    throw new GitError("Give a branch name of 1 to 200 characters.");
  const valid = await run(cwd, ["check-ref-format", "--branch", name]);
  if (valid.code !== 0) throw new GitError(`"${name}" is not a valid branch name.`);
  const exists = await run(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
  if (exists.code === 0) throw new GitError(`Branch ${name} already exists.`);
  const hash = await resolveCommit(cwd, commit);
  await git(cwd, ["branch", "--no-track", name, hash]);
  return hash;
}

/** Checkout, cherry-pick or revert; a conflict ends it, undone when the settings say so. */
export async function applyAction(
  cwd: string,
  action: Action,
  name: string,
  config: Pick<Configuration, "mainline" | "abortOnConflict">,
): Promise<Outcome> {
  const hash = await resolveCommit(cwd, name);
  let args: string[];
  if (action === "checkout") {
    const local = await run(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
    args = local.code === 0 ? ["switch", name] : ["switch", "--detach", hash];
  } else {
    const parents = await git(cwd, ["rev-list", "--no-walk", "--parents", hash]);
    const merge = parents.stdout.trim().split(" ").length > 2;
    args =
      action === "revert"
        ? ["revert", "--no-edit", ...(merge ? ["-m", String(config.mainline)] : []), hash]
        : ["cherry-pick", ...(merge ? ["-m", String(config.mainline)] : []), hash];
  }
  // Trusted: the repository's own hooks (post-checkout, commit-msg) run as they would for the person.
  const ran = await run(cwd, args, {
    trusted: true,
    timeoutMs: TIMEOUT_MS,
    maxBytes: OUTPUT_BYTES,
  });
  let aborted = false;
  if (ran.code !== 0 && action !== "checkout" && config.abortOnConflict)
    aborted = (await run(cwd, [action, "--abort"], { trusted: true })).code === 0;
  const text = `${ran.stdout}${ran.stderr}`.trim();
  return {
    ok: ran.code === 0,
    exitCode: ran.code,
    aborted,
    text: text.length > TEXT_CHARS ? `…${text.slice(-TEXT_CHARS)}` : text,
  };
}
