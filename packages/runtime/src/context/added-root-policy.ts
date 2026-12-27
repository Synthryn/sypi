import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, sep } from "node:path";
import { realPath } from "../../../protocol/src/real-path.ts";
import { runsWindows } from "../commands/command-platform.ts";

export const inside = (root: string, path: string): boolean => {
  const rest = relative(root, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};

/** System trees that hold no project: a root there (or under it) is broad. */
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
/** Folders that only contain other people's or the system's data: broad themselves, not what is below. */
const SYSTEM_FOLDERS = ["/Users", "/home", "/Volumes", "/var", "/private", "/private/var", "/opt"];

function systemDirectory(physical: string, env: NodeJS.ProcessEnv): boolean {
  const windows = runsWindows();
  const trees = windows
    ? [env["SystemRoot"], env["ProgramFiles"], env["ProgramFiles(x86)"], env["ProgramData"]]
    : SYSTEM_TREES;
  // Windows compares names without case, which `relative` does and `===` does not.
  const folders = windows ? [dirname(real(homedir()))] : SYSTEM_FOLDERS;
  return (
    folders.some((folder) => relative(folder, physical) === "") ||
    trees.some((tree) => tree && inside(windows ? real(tree) : tree, physical))
  );
}

export const real = (path: string): string => {
  try {
    return realPath(path);
  } catch {
    return path;
  }
};

interface AddedRootContext {
  /** Physical path of the workspace. */
  readonly workspace: string;
  readonly stateDirectory: string;
  readonly env?: NodeJS.ProcessEnv;
}

/** SyPi's own state, physical: the state directory, `SYPI_HOME` and `~/.sypi`. */
export function sypiState(stateDirectory: string | undefined, env: NodeJS.ProcessEnv): string[] {
  const home = real(homedir());
  const sypiHome = env["SYPI_HOME"];
  return [
    ...(stateDirectory === undefined ? [] : [real(stateDirectory)]),
    real(sypiHome !== undefined && isAbsolute(sypiHome) ? sypiHome : join(home, ".sypi")),
    real(join(home, ".sypi")),
  ];
}

/** Whether `physical` (symlinks resolved) is SyPi's own state or lies within it. */
export const insideSypiState = (
  physical: string,
  stateDirectory: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean => sypiState(stateDirectory, env).some((state) => inside(state, physical));

/**
 * Why `physical` (an existing directory, symlinks resolved) can never be an added root, or
 * undefined when it may: the workspace itself or anything in it, and SyPi's own state (the state
 * directory, `SYPI_HOME`, `~/.sypi`) or anything inside it. Applied when a root is added and again
 * each time one is resolved for a run.
 */
export function refuseAddedRoot(physical: string, context: AddedRootContext): string | undefined {
  if (inside(context.workspace, physical)) return `${physical} is already part of the workspace`;
  if (insideSypiState(physical, context.stateDirectory, context.env))
    return `${physical} is or lies within SyPi's own state`;
  return undefined;
}

/**
 * A warning for a root that reaches far more than one project (the filesystem root, the home
 * directory, a system directory, a parent of the workspace), or undefined for an ordinary one.
 * Such roots are allowed; the person is told.
 */
export function broadRootWarning(physical: string, context: AddedRootContext): string | undefined {
  const reach = "the agent's file tools can reach everything under it";
  if (physical === parse(physical).root) return `${physical} is the filesystem root: ${reach}`;
  if (physical === real(homedir())) return `${physical} is your home directory: ${reach}`;
  if (inside(physical, context.workspace)) return `${physical} contains the workspace: ${reach}`;
  if (systemDirectory(physical, context.env ?? process.env))
    return `${physical} is a system directory: ${reach}`;
  return undefined;
}
