import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ghEnvironment } from "./gh.ts";
import { GithubError } from "./http.ts";
import { safeGit } from "@synthryn/sypi/sdk/process";

/** Reads `.git` directly: no git process is spawned. Handles linked worktrees. */
function locate(workspace: string): { head: string; config: string } | undefined {
  let dir = resolve(workspace);
  for (;;) {
    const dot = join(dir, ".git");
    if (existsSync(dot)) {
      let gitdir = dot;
      if (statSync(dot).isFile()) {
        const target = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dot, "utf8"))?.[1]?.trim();
        if (!target) return undefined;
        gitdir = isAbsolute(target) ? target : resolve(dir, target);
      }
      const common = join(gitdir, "commondir");
      const shared = existsSync(common)
        ? resolve(gitdir, readFileSync(common, "utf8").trim())
        : gitdir;
      return { head: join(gitdir, "HEAD"), config: join(shared, "config") };
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function currentBranch(workspace: string): string | undefined {
  const where = locate(workspace);
  if (!where || !existsSync(where.head)) return undefined;
  return /^ref:\s*refs\/heads\/(.+)$/mu.exec(readFileSync(where.head, "utf8"))?.[1]?.trim();
}

/** `owner/name` of the `origin` remote when it lives on `host`. */
export function originRepository(workspace: string, host: string): string | undefined {
  const where = locate(workspace);
  if (!where || !existsSync(where.config)) return undefined;
  const remote = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/u.exec(
    readFileSync(where.config, "utf8"),
  )?.[1];
  if (!remote) return undefined;
  const match =
    /^[a-z+]+:\/\/(?:[^@/]+@)?(?<host>[^/:]+)(?::\d+)?\/(?<path>.+)$/iu.exec(remote) ??
    /^(?:[^@/]+@)?(?<host>[^:/]+):(?<path>[^/].*)$/u.exec(remote);
  const path = match?.groups?.["path"]?.replace(/\.git$/u, "").replace(/\/$/u, "");
  if (match?.groups?.["host"]?.toLowerCase() !== host.replace(/:\d+$/u, "").toLowerCase())
    return undefined;
  return path && /^[^/]+\/[^/]+$/u.test(path) ? path : undefined;
}

/** Runs one git command with an argv array (never a shell) in the workspace; the text is git's own words. */
async function runGit(
  command: string,
  argv: readonly string[],
  workspace: string,
  timeoutMs: number,
): Promise<{ ok: boolean; text: string; out: string }> {
  const {
    promise,
    resolve: done,
    reject,
  } = Promise.withResolvers<{
    ok: boolean;
    text: string;
    out: string;
  }>();
  const safe = await safeGit(workspace, argv, {
    env: { ...ghEnvironment(), GIT_EDITOR: "true" },
  }).catch((error: Error) => error);
  if (safe instanceof Error) return { ok: false, text: safe.message.slice(0, 500), out: "" };
  const child = spawn(command, safe.args, {
    cwd: workspace,
    stdio: ["ignore", "pipe", "pipe"],
    env: safe.env,
  });
  let said = "";
  let out = "";
  const collect = (chunk: Buffer) => {
    if (said.length < 4096) said += chunk.toString("utf8");
  };
  // Commit ids are compared from stdout alone, so a stderr warning cannot corrupt them.
  child.stdout.on("data", (chunk: Buffer) => {
    if (out.length < 4096) out += chunk.toString("utf8");
    collect(chunk);
  });
  child.stderr.on("data", collect);
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  child.on("error", (error) => {
    clearTimeout(timer);
    reject(new GithubError(`Could not run ${command}: ${error.message}`, "unknown"));
  });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    done({
      ok: code === 0,
      text: signal ? `${command} was stopped (${signal})` : said.trim().slice(0, 500),
      out: out.trim(),
    });
  });
  return promise;
}

/**
 * Brings pull request `number` into the local `pr-N` branch and checks it out, never losing work.
 * The head is fetched to a private ref (not FETCH_HEAD, which a concurrent fetch can rewrite), so a force-pushed PR and an already checked-out `pr-N` both work.
 * `pr-N` only moves when it still sits where this plugin last left it (`refs/sypi/pr-N-head`, so a
 * force-push is followed) or the move is a fast-forward; `reset --keep` protects uncommitted edits.
 */
export async function checkoutPullRequest(
  command: string,
  number: number,
  workspace: string,
  timeoutMs: number,
): Promise<string[]> {
  const branch = `pr-${number}`;
  const ref = `refs/heads/${branch}`;
  const mark = `refs/sypi/${branch}-head`;
  const fetched = `refs/sypi/${branch}-fetched`;
  const git = (...argv: string[]) => runGit(command, argv, workspace, timeoutMs);
  const must = async (what: string, ...argv: string[]): Promise<string> => {
    const ran = await git(...argv);
    if (!ran.ok) throw new GithubError(`${what}: ${ran.text.split("\n")[0] ?? "git failed"}`);
    return ran.out;
  };
  await must(
    `Could not fetch pull request #${number} from origin`,
    "fetch",
    "origin",
    `+refs/pull/${number}/head:${fetched}`,
  );
  const head = await must(
    "Could not read the fetched pull request",
    "rev-parse",
    "--verify",
    `${fetched}^{commit}`,
  );
  const local = await git("rev-parse", "--verify", "--quiet", ref);
  if (!local.ok) {
    await must(`Could not create ${branch}`, "branch", branch, head);
  } else if (local.out !== head) {
    const untouched = local.out === (await git("rev-parse", "--verify", "--quiet", mark)).out;
    const forward = (await git("merge-base", "--is-ancestor", local.out, head)).ok;
    if (!untouched && !forward)
      throw new GithubError(
        `${branch} has commits that are not on the pull request head (it may also have been force-pushed). Nothing was changed. Push or keep them elsewhere, then rename it with git branch -m ${branch} ${branch}-old and check out again.`,
      );
    if (currentBranch(workspace) === branch)
      await must(
        `Could not update ${branch} (uncommitted changes in the way?)`,
        "reset",
        "--keep",
        head,
      );
    else await must(`Could not update ${branch}`, "branch", "-f", branch, head);
  }
  await must(`Could not switch to ${branch}`, "checkout", branch);
  await must(`Could not record ${branch}`, "update-ref", mark, head);
  return [`${branch} is at ${head.slice(0, 9)}`];
}
