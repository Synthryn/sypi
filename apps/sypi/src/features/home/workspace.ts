import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface WorkspaceInfo {
  /** The git branch; `undefined` outside a repository. */
  readonly branch: string | undefined;
  /** Files with changes, untracked ones included; `undefined` outside a repository. */
  readonly changed: number | undefined;
  /** The first project type whose marker file is in the folder. */
  readonly project: string | undefined;
}

/** The branch and the number of changed files from `git status --porcelain=v1 --branch`. */
export function parseStatus(output: string): { branch: string; changed: number } {
  const lines = output.split("\n").filter((line) => line !== "");
  const head = lines.find((line) => line.startsWith("## "))?.slice(3) ?? "";
  const unborn = /^No commits yet on (.+)$/u.exec(head);
  const branch = unborn?.[1] ?? head.split("...")[0] ?? "";
  return { branch, changed: lines.filter((line) => !line.startsWith("## ")).length };
}

/** Reads the folder lazily: two cheap commands, each bounded in time and output. */
export async function readWorkspace(
  directory: string,
  markers: readonly (readonly [file: string, type: string])[],
  git = true,
): Promise<WorkspaceInfo> {
  const [status, names] = await Promise.all([
    git
      ? run("git", ["status", "--porcelain=v1", "--branch"], {
          cwd: directory,
          timeout: 4000,
          maxBuffer: 8 * 1024 * 1024,
        }).then(
          ({ stdout }) => parseStatus(stdout),
          () => undefined,
        )
      : undefined,
    readdir(directory).then(
      (found) => new Set(found),
      () => new Set<string>(),
    ),
  ]);
  return {
    branch: status?.branch,
    changed: status?.changed,
    project: markers.find(([file]) => names.has(file))?.[1],
  };
}
