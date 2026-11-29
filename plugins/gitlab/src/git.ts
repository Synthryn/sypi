import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { PATH } from "./config.ts";

/** The config file shared by every worktree of the checkout at `workspace`; reads `.git` directly, no git process. */
function configFile(workspace: string): string | undefined {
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
      return join(shared, "config");
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** `group/subgroup/name` of the `origin` remote when it lives on the configured GitLab host. */
export function originProject(workspace: string, baseUrl: string): string | undefined {
  const file = configFile(workspace);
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
