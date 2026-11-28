import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

interface Where {
  /** The checkout's own git directory (a linked worktree has its own HEAD). */
  head: string;
  /** The directory shared by every worktree: config, refs, packed refs. */
  shared: string;
}

/** Reads `.git` directly: no git process is spawned. Handles linked worktrees. */
function locate(workspace: string): Where | undefined {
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
      return { head: join(gitdir, "HEAD"), shared };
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

/** The commit HEAD points at, from the loose ref, else packed-refs; a detached HEAD is its own commit. */
export function headCommit(workspace: string): string | undefined {
  const where = locate(workspace);
  if (!where || !existsSync(where.head)) return undefined;
  const head = readFileSync(where.head, "utf8").trim();
  const ref = /^ref:\s*(\S+)$/u.exec(head)?.[1];
  if (!ref) return /^[0-9a-f]{40,64}$/u.test(head) ? head : undefined;
  const loose = join(where.shared, ref);
  if (existsSync(loose)) {
    const sha = readFileSync(loose, "utf8").trim();
    if (/^[0-9a-f]{40,64}$/u.test(sha)) return sha;
  }
  const packed = join(where.shared, "packed-refs");
  if (!existsSync(packed)) return undefined;
  return readFileSync(packed, "utf8")
    .split("\n")
    .map((line) => /^([0-9a-f]{40,64}) (\S+)$/u.exec(line))
    .find((match) => match?.[2] === ref)?.[1];
}

/** `owner/name` of the `origin` remote when it lives on the configured Forgejo host. */
export function originRepository(workspace: string, baseUrl: string): string | undefined {
  const where = locate(workspace);
  const config = where && join(where.shared, "config");
  if (!config || !existsSync(config)) return undefined;
  const remote = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/u.exec(
    readFileSync(config, "utf8"),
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
