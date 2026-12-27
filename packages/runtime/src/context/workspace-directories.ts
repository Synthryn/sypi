import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { setAside } from "../storage/set-aside.ts";
import { MAX_ADDED_DIRECTORIES, parseDirectories } from "./added-directories.ts";
import { broadRootWarning, real, refuseAddedRoot } from "./added-root-policy.ts";
import { realPath } from "../../../protocol/src/real-path.ts";
import { runsWindows } from "../commands/command-platform.ts";
import { windowsPathRefusal } from "../tools/windows-paths.ts";

/**
 * The directories added to one workspace, kept in the runtime's private state: keyed by the
 * workspace alone, so every session there sees them, and never in the profile or the repository,
 * so no other workspace, exported profile or the workspace's own files can add or carry them.
 */
export function openWorkspaceDirectories(stateDirectory: string, workspaceDirectory: string) {
  const folder = openPrivateSubdirectory(stateDirectory, workspaceDirectory, "directories");
  const path = join(
    folder,
    `${createHash("sha256").update(realPath(workspaceDirectory)).digest("hex")}.json`,
  );
  return {
    /**
     * The saved directories; none when nothing is saved. A damaged file is set aside as `.bad-<time>` and
     * reads as none; one that cannot be read at all throws, so a write never replaces it blind.
     */
    read(): readonly string[] {
      let saved: unknown;
      try {
        saved = readPrivateJson(path, 128 * 1024);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        setAside(path);
        return [];
      }
      if (saved === undefined) return [];
      const directories = parseDirectories(saved);
      if (directories === undefined) setAside(path);
      return directories ?? [];
    },
    write(directories: readonly string[]): void {
      writePrivateJsonAtomic(path, directories, 128 * 1024);
    },
  };
}

/** Validates the absolute `path` against the policy and the list; the new list or the reason. */
export async function addWorkspaceDirectory(
  current: readonly string[],
  path: string,
  context: { readonly workspace: string; readonly stateDirectory: string },
): Promise<readonly string[] | string> {
  if (!isAbsolute(path)) return `${path} is not an absolute path`;
  const refusal = runsWindows() ? windowsPathRefusal(path) : undefined;
  if (refusal !== undefined) return refusal;
  const physical = await realpath(path).catch(() => undefined);
  if (physical === undefined) return `${path} does not exist`;
  if (!(await lstat(physical)).isDirectory()) return `${path} is not a directory`;
  if (current.includes(physical)) return `${physical} is already added`;
  if (current.length >= MAX_ADDED_DIRECTORIES)
    return `a workspace holds at most ${MAX_ADDED_DIRECTORIES} added directories`;
  return (
    refuseAddedRoot(physical, {
      workspace: real(context.workspace),
      stateDirectory: context.stateDirectory,
    }) ?? [...current, physical]
  );
}

/** The warnings of the broad roots among `directories`, one `{ path, reason }` each. */
export function broadRoots(
  directories: readonly string[],
  context: { readonly workspace: string; readonly stateDirectory: string },
): readonly { readonly path: string; readonly reason: string }[] {
  const workspace = real(context.workspace);
  return directories.flatMap((path) => {
    const reason = broadRootWarning(path, { workspace, stateDirectory: context.stateDirectory });
    return reason === undefined ? [] : [{ path, reason }];
  });
}
