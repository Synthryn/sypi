import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { promisify } from "node:util";
import { safeGit } from "../../../../../packages/runtime/src/commands/safe-git.ts";

const run = promisify(execFile);

export interface WorkspaceInfo {
  /** The git branch; `undefined` outside a repository. */
  readonly branch: string | undefined;
  /** Files with changes, untracked ones included; `undefined` outside a repository. */
  readonly changed: number | undefined;
  /** The first project type whose marker file is in the folder. */
  readonly project: string | undefined;
}

export function parseStatus(output: string): { branch: string; changed: number } {
  const lines = output.split("\n").filter((line) => line !== "");
  const head = lines.find((line) => line.startsWith("## "))?.slice(3) ?? "";
  const unborn = /^No commits yet on (.+)$/u.exec(head);
  const branch = unborn?.[1] ?? head.split("...")[0] ?? "";
  return { branch, changed: lines.filter((line) => !line.startsWith("## ")).length };
}

export async function readWorkspace(
  directory: string,
  markers: readonly (readonly [file: string, type: string])[],
  git = true,
): Promise<WorkspaceInfo> {
  const [status, names] = await Promise.all([
    git
      ? safeGit(directory, ["status", "--porcelain=v1", "--branch"])
          .then((safe) =>
            run("git", safe.args, {
              cwd: directory,
              env: safe.env,
              timeout: 4000,
              maxBuffer: 8 * 1024 * 1024,
            }),
          )
          .then(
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
