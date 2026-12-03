import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ghEnvironment } from "./gh.ts";
import { GithubError } from "./http.ts";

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
export function runGit(
  command: string,
  argv: readonly string[],
  workspace: string,
  timeoutMs: number,
): Promise<{ ok: boolean; text: string }> {
  const { promise, resolve: done, reject } = Promise.withResolvers<{ ok: boolean; text: string }>();
  const child = spawn(command, [...argv], {
    cwd: workspace,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...ghEnvironment(), GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" },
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
    reject(new GithubError(`Could not run ${command}: ${error.message}`, "unknown"));
  });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    done({
      ok: code === 0,
      text: signal ? `${command} was stopped (${signal})` : said.trim().slice(0, 500),
    });
  });
  return promise;
}
