import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, sep } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { MAX_ADDED_DIRECTORIES, parseDirectories } from "./added-directories.ts";

/**
 * The directories one session added, kept in the runtime's state beside the workspace's other
 * private state: keyed by workspace and session, never in the profile, so no other session, other
 * workspace, exported profile or fork or handoff copy ever carries them.
 */
export function openSessionDirectories(stateDirectory: string, workspaceDirectory: string) {
  const folder = openPrivateSubdirectory(stateDirectory, workspaceDirectory, "directories");
  const workspace = createHash("sha256").update(realpathSync(workspaceDirectory)).digest("hex");
  const pathOf = (sessionId: string): string =>
    join(folder, `${workspace}.${createHash("sha256").update(sessionId).digest("hex")}.json`);
  return {
    /** The session's saved directories; none when nothing (or nothing usable) is saved. */
    read(sessionId: string): readonly string[] {
      try {
        return parseDirectories(readPrivateJson(pathOf(sessionId), 128 * 1024)) ?? [];
      } catch {
        return [];
      }
    },
    write(sessionId: string, directories: readonly string[]): void {
      writePrivateJsonAtomic(pathOf(sessionId), directories, 128 * 1024);
    },
  };
}

export type SessionDirectories = ReturnType<typeof openSessionDirectories>;

const inside = (root: string, path: string): boolean => {
  const rest = relative(root, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};

/** System trees that hold no project: refused with everything under them. */
const SYSTEM_TREES = [
  "/etc",
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/dev",
  "/proc",
  "/sys",
  "/boot",
  "/lib",
  "/lib64",
  "/Library",
  "/private/etc",
  "/private/var/db",
  "/private/var/root",
  "/var/lib",
  "/var/log",
] as const;
/** Folders that only contain other people's or the system's data: refused themselves, not what is below. */
const SYSTEM_FOLDERS = ["/Users", "/home", "/Volumes", "/var", "/private", "/private/var", "/opt"];

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * Why `physical` (an existing directory, symlinks resolved) can never be an added root, or
 * undefined when it may. The agent's file tools reach everything under a root, so the roots that
 * hold the workspace, the runtime's private state, SyPi's home, the user's home or the system are refused.
 */
export function refuseAddedRoot(input: {
  readonly physical: string;
  readonly workspace: string;
  readonly stateDirectory: string;
  readonly env?: NodeJS.ProcessEnv;
}): string | undefined {
  const { physical, workspace } = input;
  const env = input.env ?? process.env;
  const home = real(homedir());
  const sypiHome = env["SYPI_HOME"];
  const guarded = [
    real(input.stateDirectory),
    real(sypiHome !== undefined && sypiHome !== "" ? sypiHome : join(home, ".sypi")),
    real(join(home, ".sypi")),
  ];
  if (physical === parse(physical).root) return `${physical} is the filesystem root`;
  if (physical === home) return `${physical} is your home directory`;
  if (inside(workspace, physical)) return `${physical} is already part of the workspace`;
  if (inside(physical, workspace)) return `${physical} contains the workspace`;
  if (guarded.some((state) => inside(physical, state) || inside(state, physical)))
    return `${physical} is or holds SyPi's own state`;
  if (
    SYSTEM_FOLDERS.some((folder) => physical === folder) ||
    SYSTEM_TREES.some((tree) => inside(tree, physical))
  )
    return `${physical} is a system directory`;
  return undefined;
}

/** Validates the absolute `path` against the policy and the list; the new list or the reason. */
export async function addSessionDirectory(
  current: readonly string[],
  path: string,
  context: { readonly workspace: string; readonly stateDirectory: string },
): Promise<readonly string[] | string> {
  if (!isAbsolute(path)) return `${path} is not an absolute path`;
  const physical = await realpath(path).catch(() => undefined);
  if (physical === undefined) return `${path} does not exist`;
  if (!(await lstat(physical)).isDirectory()) return `${path} is not a directory`;
  if (current.includes(physical)) return `${physical} is already added`;
  if (current.length >= MAX_ADDED_DIRECTORIES)
    return `a session holds at most ${MAX_ADDED_DIRECTORIES} added directories`;
  return (
    refuseAddedRoot({
      physical,
      workspace: real(context.workspace),
      stateDirectory: context.stateDirectory,
    }) ?? [...current, physical]
  );
}
