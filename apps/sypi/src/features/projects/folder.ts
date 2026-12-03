import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { FolderInfo } from "./model.ts";

const text = (path: string): Promise<string | undefined> =>
  readFile(path, "utf8").then(
    (content) => content,
    () => undefined,
  );

/** The branch from a repository's HEAD file: no process, one or two small reads. */
async function branchOf(directory: string): Promise<string | undefined> {
  let git = join(directory, ".git");
  const pointer = await text(git);
  // A worktree or submodule: `.git` is a file naming the real folder.
  if (pointer !== undefined) {
    const target = /^gitdir:\s*(.+)$/mu.exec(pointer)?.[1]?.trim();
    if (target === undefined) return undefined;
    git = isAbsolute(target) ? target : join(dirname(git), target);
  }
  const head = (await text(join(git, "HEAD")))?.trim();
  if (head === undefined || head === "") return undefined;
  const ref = /^ref:\s*refs\/heads\/(.+)$/u.exec(head)?.[1];
  return ref ?? head.slice(0, 7);
}

/** Whether the folder is still there and which branch it is on. */
export async function readFolder(directory: string, git = true): Promise<FolderInfo> {
  const found = await stat(directory).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
  return { exists: found, branch: found && git ? await branchOf(directory) : undefined };
}
