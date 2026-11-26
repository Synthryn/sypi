import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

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

/** `owner/name` of the `origin` remote when it lives on the configured Forgejo host. */
export function originRepository(workspace: string, baseUrl: string): string | undefined {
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
  if (match?.groups?.["host"]?.toLowerCase() !== new URL(baseUrl).hostname.toLowerCase())
    return undefined;
  return path && /^[^/]+\/[^/]+$/u.test(path) ? path : undefined;
}
