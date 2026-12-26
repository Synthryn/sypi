import { spawn } from "node:child_process";
import { GitRefused, safeGit } from "../commands/safe-git.ts";

/** What git does not ignore under a workspace: its files, and every folder that holds one. */
export type VisibleFiles = {
  readonly files: ReadonlySet<string>;
  readonly folders: ReadonlySet<string>;
};

const OUTPUT_LIMIT = 64 * 1024 * 1024;

/**
 * The tracked and not-ignored files under `root` (workspace-relative, `/` separators), or undefined
 * when there is no repository or git cannot answer, in which case nothing is left out. Throws where
 * SyPi refuses to run git: the ignored files are there, and must not show up unannounced.
 */
const LIST = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];

export async function visibleFiles(root: string): Promise<VisibleFiles | undefined> {
  const safe = await safeGit(root, LIST).catch((error: unknown) => {
    if (error instanceof GitRefused) throw error;
    return undefined;
  });
  if (safe === undefined) return undefined;
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const done = (value: VisibleFiles | undefined) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const child = spawn("git", safe.args, {
        cwd: root,
        env: safe.env,
        stdio: ["ignore", "pipe", "ignore"],
      });
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > OUTPUT_LIMIT) {
          child.kill();
          done(undefined);
        } else chunks.push(chunk);
      });
      child.on("error", () => done(undefined));
      child.on("close", (code) => {
        if (code !== 0) return done(undefined);
        const files = new Set<string>();
        const folders = new Set<string>();
        for (const path of Buffer.concat(chunks).toString("utf8").split("\0")) {
          if (path === "") continue;
          files.add(path);
          for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1))
            folders.add(path.slice(0, at));
        }
        done({ files, folders });
      });
    } catch {
      done(undefined);
    }
  });
}
