import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { PATH } from "./config.ts";
import { safeGit } from "@synthryn/sypi/sdk/process";

/** HEAD of this worktree and the config shared by every worktree of the checkout at `workspace`; reads `.git` directly, no git process. */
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

/** The branch the workspace is on; undefined for a detached HEAD or no checkout. */
export function currentBranch(workspace: string): string | undefined {
  const head = locate(workspace)?.head;
  if (!head || !existsSync(head)) return undefined;
  return /^ref:\s*refs\/heads\/(.+)$/mu.exec(readFileSync(head, "utf8"))?.[1]?.trim();
}

/** `group/subgroup/name` of the `origin` remote when it lives on the configured GitLab host. */
export function originProject(workspace: string, baseUrl: string): string | undefined {
  const file = locate(workspace)?.config;
  if (!file || !existsSync(file)) return undefined;
  const remote = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/u.exec(
    readFileSync(file, "utf8"),
  )?.[1];
  if (!remote) return undefined;
  const match =
    /^[a-z+]+:\/\/(?:[^@/]+@)?(?<host>[^/:]+)(?::\d+)?\/(?<path>.+)$/iu.exec(remote) ??
    /^(?:[^@/]+@)?(?<host>[^:/]+):(?<path>[^/].*)$/u.exec(remote);
  const path = match?.groups?.["path"]?.replace(/\.git$/u, "").replace(/\/+$/u, "");
  if (match?.groups?.["host"]?.toLowerCase() !== new URL(baseUrl).hostname.toLowerCase())
    return undefined;
  return path && PATH.test(path) ? path : undefined;
}

/** Runs git with an argv array (never a shell) in the workspace; `text` is git's own words. */
export async function runGit(
  argv: readonly string[],
  workspace: string,
  timeoutMs: number,
): Promise<{ ok: boolean; text: string }> {
  // The push the user approved runs the repository's own pre-push hook.
  const safe = await safeGit(workspace, argv, {
    env: { ...process.env, GIT_EDITOR: "true" },
    hooks: argv[0] === "push",
  }).catch((error: Error) => error);
  if (safe instanceof Error) return { ok: false, text: safe.message.slice(0, 500) };
  return new Promise((done, reject) => {
    const child = spawn("git", safe.args, {
      cwd: workspace,
      stdio: ["ignore", "pipe", "pipe"],
      env: safe.env,
    });
    let said = "";
    const collect = (chunk: Buffer) => {
      if (said.length < 4096) said += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run git: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      done({
        ok: code === 0,
        text: signal ? `git was stopped (${signal})` : said.trim().slice(0, 500),
      });
    });
  });
}
