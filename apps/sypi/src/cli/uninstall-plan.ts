import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseActivity } from "../features/home/activity.ts";
import { parseProjects } from "../features/projects/model.ts";
import { target } from "./completions/install.ts";
import { SHELLS } from "./modes.ts";

/** Direct children of the temp folder that SyPi and its plugins create: exact names, or prefixes ending in `-`. */
export const TEMP_NAMES = [
  "sypi-code",
  "sypi-images",
  "sypi-draft-",
  "sypi-mux-",
  "sypi-gc-",
  "sypi-browser-",
  "sypi-voice-",
  "sypi-dictation-",
  "sypi-talk-",
  "sypi-web-preview-",
  "sypi-tests-",
] as const;

export interface Target {
  readonly path: string;
  readonly bytes: number;
  readonly what: string;
}

export interface Worktree {
  /** Where git runs for this worktree: the repository's shared git directory. */
  readonly gitDirectory: string;
  readonly path: string;
  readonly branch: string;
  /** Uncommitted files or commits of its own: kept, never removed. */
  readonly changed: boolean;
}

export interface Plan {
  readonly remove: readonly Target[];
  readonly worktrees: readonly Worktree[];
  readonly workspaces: readonly Target[];
  readonly zshLine: number | undefined;
}

/** Everything the inventory reads, so tests can point it at a fake machine. */
export interface Places {
  readonly home: string | undefined;
  /** State directories outside the home (`--state-directory`, the pre-home XDG one). */
  readonly states: readonly string[];
  readonly userHome: string;
  readonly tmp: string;
  readonly uid: number;
  readonly env: NodeJS.ProcessEnv;
  readonly worktreeBases: readonly string[];
  readonly branchPrefix: string;
  readonly includeWorkspaces: boolean;
}

const inside = (child: string, parent: string): boolean => {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
};

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** Bytes under `path`, never following a symlink. */
export function sizeOf(path: string): number {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const name of readdirSync(path)) total += sizeOf(join(path, name));
  return total;
}

const SYPI_HOME_MARKERS = ["state", "config", "cache", ".state-migrated.json"];
const SYPI_STATE_MARKERS = ["journal.sqlite", "runtime-workspace.json"];

/**
 * Why `path` must not be deleted whole, or undefined when it may: a filesystem root, the user's
 * home or anything holding it, the program or a workspace, or a folder SyPi did not make.
 */
export function refusal(
  path: string,
  kind: "home" | "state",
  keep: {
    readonly userHome: string;
    readonly checkout: string;
    readonly workspaces: readonly string[];
  },
): string | undefined {
  const physical = real(path);
  if (dirname(physical) === physical) return `${path} is a filesystem root`;
  for (const [what, held] of [
    ["your home folder", keep.userHome],
    ["the SyPi program", keep.checkout],
    ...keep.workspaces.map((workspace) => ["the workspace", workspace]),
  ] as const)
    if (inside(real(held), physical)) return `${path} holds ${what} ${held}`;
  const markers = kind === "home" ? SYPI_HOME_MARKERS : SYPI_STATE_MARKERS;
  if (!markers.some((name) => existsSync(join(physical, name))))
    return `${path} does not look like a SyPi ${kind === "home" ? "home" : "state folder"} (none of ${markers.join(", ")})`;
  return undefined;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Folders SyPi has opened, from the lists the home keeps (both are capped, so older ones may be missing). */
export function knownWorkspaces(home: string | undefined): string[] {
  if (home === undefined) return [];
  const found = new Set(parseProjects(readText(join(home, "projects.json"))).map((p) => p.path));
  for (const activity of Object.values(parseActivity(readText(join(home, "home-activity.json")))))
    if (activity.workspace !== undefined) found.add(activity.workspace);
  return [...found].filter((path) => isAbsolute(path));
}

interface Ran {
  readonly code: number;
  readonly out: string;
}

/** Git without hooks or a filesystem monitor, as the runtime runs it on children's worktrees. */
export function git(cwd: string, args: readonly string[]): Promise<Ran> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  return new Promise((done) => {
    execFile(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
      { cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
      (error, stdout) =>
        done({
          code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
          out: stdout,
        }),
    );
  });
}

const line = async (cwd: string, args: readonly string[]): Promise<string | undefined> => {
  const ran = await git(cwd, args);
  return ran.code === 0 ? ran.out.trim() : undefined;
};

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A worktree at exactly `path` on a branch starting with `prefix`; a child's must also carry the
 * runtime's `sypi-owner` marker naming a process that is gone. Anything else is not SyPi's.
 */
async function worktreeAt(
  path: string,
  prefix: string,
  marked: boolean,
): Promise<Worktree | undefined> {
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) return undefined;
  // A folder that is no longer a worktree would otherwise answer for the repository around it.
  const top = await line(path, ["rev-parse", "--show-toplevel"]);
  if (top === undefined || real(top) !== real(path)) return undefined;
  const own = await line(path, ["rev-parse", "--absolute-git-dir"]);
  const common = await line(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const branch = await line(path, ["symbolic-ref", "--short", "HEAD"]);
  if (
    own === undefined ||
    common === undefined ||
    branch === undefined ||
    !branch.startsWith(prefix)
  )
    return undefined;
  if (marked) {
    const pid = Number(readText(join(own, "sypi-owner")));
    if (!Number.isInteger(pid) || pid <= 0 || (pid !== process.pid && alive(pid))) return undefined;
  }
  const status = await line(path, ["status", "--porcelain", "--untracked-files=normal"]);
  // The branch's oldest reflog entry is where it started, as the runtime's own leftover check reads it.
  const base = (await line(common, ["reflog", "show", "--format=%H", branch]))?.split("\n").at(-1);
  const ahead =
    base === undefined || base === ""
      ? 1
      : Number(await line(path, ["rev-list", "--count", `${base}..HEAD`]));
  return { gitDirectory: common, path, branch, changed: status !== "" || !(ahead === 0) };
}

/** Child-agent worktrees under the worktree folders, and autoresearch ones recorded in their `meta.json`. */
async function worktrees(places: Places, states: readonly string[]): Promise<Worktree[]> {
  const found: Worktree[] = [];
  const seen = new Set<string>();
  const add = (worktree: Worktree | undefined) => {
    if (worktree === undefined || seen.has(real(worktree.path))) return;
    seen.add(real(worktree.path));
    found.push(worktree);
  };
  for (const base of places.worktreeBases) {
    let names: string[] = [];
    try {
      names = readdirSync(base);
    } catch {
      continue;
    }
    for (const name of names) add(await worktreeAt(join(base, name), places.branchPrefix, true));
  }
  for (const state of states) {
    let plugins: string[] = [];
    try {
      plugins = readdirSync(join(state, "data"));
    } catch {
      continue;
    }
    for (const plugin of plugins) {
      const experiments = join(state, "data", plugin, "experiments");
      let names: string[] = [];
      try {
        names = readdirSync(experiments);
      } catch {
        continue;
      }
      for (const name of names) {
        let meta: unknown;
        try {
          meta = JSON.parse(readText(join(experiments, name, "meta.json")) ?? "null");
        } catch {
          continue;
        }
        if (meta === null || typeof meta !== "object" || !("worktree" in meta)) continue;
        if (typeof meta.worktree === "string")
          add(await worktreeAt(meta.worktree, "autoresearch/", false));
      }
    }
  }
  return found;
}

function temps(places: Places): Target[] {
  let names: string[] = [];
  try {
    names = readdirSync(places.tmp);
  } catch {
    return [];
  }
  return names
    .filter((name) =>
      TEMP_NAMES.some((known) => (known.endsWith("-") ? name.startsWith(known) : name === known)),
    )
    .map((name) => join(places.tmp, name))
    .filter((path) => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      return stat !== undefined && !stat.isSymbolicLink() && stat.uid === places.uid;
    })
    .map((path) => ({ path, bytes: sizeOf(path), what: "temporary files" }));
}

/** Everything `sypi --uninstall` would remove or leave, read without changing anything. */
export async function inventory(places: Places): Promise<Plan> {
  const remove: Target[] = [];
  const states =
    places.home === undefined ? places.states : [join(places.home, "state"), ...places.states];
  for (const shell of SHELLS) {
    const path = target(shell, { ...places.env, HOME: places.userHome });
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined)
      remove.push({ path, bytes: sizeOf(path), what: `${shell} completions` });
  }
  remove.push(...temps(places));
  const workspaces = knownWorkspaces(places.home)
    .map((workspace) => join(workspace, ".sypi"))
    .filter(
      (path) =>
        lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true &&
        (places.home === undefined || real(path) !== real(places.home)),
    )
    .map((path) => ({ path, bytes: sizeOf(path), what: "workspace files" }));
  if (places.includeWorkspaces) remove.push(...workspaces);
  for (const state of places.states)
    if (existsSync(state)) remove.push({ path: state, bytes: sizeOf(state), what: "state" });
  if (places.home !== undefined && existsSync(places.home))
    remove.push({ path: places.home, bytes: sizeOf(places.home), what: "SyPi home" });
  const rc = readText(join(places.userHome, ".zshrc"))?.split("\n");
  const zshLine = rc?.findIndex((text) => text.trim() === "fpath=(~/.zfunc $fpath)");
  return {
    remove,
    worktrees: await worktrees(places, states),
    workspaces: places.includeWorkspaces ? [] : workspaces,
    zshLine: zshLine === undefined || zshLine < 0 ? undefined : zshLine + 1,
  };
}

/** `12.3 MB`. */
export function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}
