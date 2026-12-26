import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { safeGit } from "../../../../../packages/runtime/src/commands/safe-git.ts";

export interface Git {
  readonly branch: string;
  /** Changed and untracked paths. */
  readonly dirty: number;
  /** Of those, paths with a change in the index, a change in the worktree, and not yet tracked. */
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly ahead: number;
  readonly behind: number;
  /** Lines added and removed in tracked text files against HEAD, staged and unstaged together. */
  readonly added: number;
  readonly removed: number;
}
export interface Battery {
  readonly percent: number;
  readonly charging: boolean;
}
export interface Load {
  readonly load1: number;
  readonly cpus: number;
}
/** Tool version by short name (`node`, `py`, `go`, `rust`), for the tools the workspace uses. */
export type Versions = Readonly<Record<string, string>>;

/** What the segments read from the machine; tests replace it. A source that cannot answer returns `null`. */
export interface Sources {
  git(workspace: string): Promise<Git | null>;
  battery(): Promise<Battery | null>;
  versions(workspace: string): Promise<Versions>;
  load(): Load;
}

const exec = promisify(execFile);
async function run(file: string, args: string[], cwd?: string): Promise<string | null> {
  try {
    return (await exec(file, args, { cwd, timeout: 1500, maxBuffer: 1 << 20 })).stdout;
  } catch {
    return null;
  }
}

async function git(args: string[], cwd: string): Promise<string | null> {
  try {
    const safe = await safeGit(cwd, args);
    return (await exec("git", safe.args, { cwd, env: safe.env, timeout: 1500, maxBuffer: 1 << 20 }))
      .stdout;
  } catch {
    return null;
  }
}

/** `git status --porcelain=v1 --branch`: the first line names the branch, each other line is a change. */
export function parseGit(out: string): Git | null {
  const [head = "", ...rest] = out.split("\n");
  const match = /^## (?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.|\s|$)/u.exec(head);
  if (match?.[1] === undefined) return null;
  const changes = rest.filter((line) => line !== "");
  const count = (word: string): number =>
    Number(new RegExp(`${word} (\\d+)`, "u").exec(head)?.[1] ?? 0);
  return {
    branch: head.startsWith("## HEAD (no branch)") ? "detached" : match[1],
    dirty: changes.length,
    staged: changes.filter((line) => !"? ".includes(line.charAt(0))).length,
    unstaged: changes.filter((line) => !line.startsWith("??") && line.charAt(1) !== " ").length,
    untracked: changes.filter((line) => line.startsWith("??")).length,
    ahead: count("ahead"),
    behind: count("behind"),
    added: 0,
    removed: 0,
  };
}

/** `git diff --numstat HEAD`: `added<TAB>removed<TAB>path` per file; binary files print `-` and count nothing. */
export function parseNumstat(out: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of out.split("\n")) {
    const match = /^(\d+)\t(\d+)\t/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    added += Number(match[1]);
    removed += Number(match[2]);
  }
  return { added, removed };
}

/** `pmset -g batt` on macOS: `-InternalBattery-0 (id=1)  82%; discharging; 4:21 remaining`. A desktop has no such line. */
export function parsePmset(out: string): Battery | null {
  const match = /(\d{1,3})%;\s*([a-z ]+)/iu.exec(out);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { percent: Number(match[1]), charging: !/^discharging/iu.test(match[2]) };
}

function sysfsBattery(): Battery | null {
  const root = "/sys/class/power_supply";
  try {
    const name = readdirSync(root).find((entry) => entry.startsWith("BAT"));
    if (name === undefined) return null;
    const percent = Number(readFileSync(join(root, name, "capacity"), "utf8"));
    const status = readFileSync(join(root, name, "status"), "utf8").trim();
    return Number.isFinite(percent) ? { percent, charging: status !== "Discharging" } : null;
  } catch {
    return null;
  }
}

/** A tool shows when the workspace has one of its marker files; its version command prints `x.y[.z]`. */
const TOOLS: readonly (readonly [string, readonly string[], string, readonly string[]])[] = [
  ["node", ["package.json", ".nvmrc", ".node-version"], "node", ["--version"]],
  [
    "py",
    ["pyproject.toml", "requirements.txt", ".python-version", "setup.py", "Pipfile"],
    "python3",
    ["--version"],
  ],
  ["go", ["go.mod"], "go", ["version"]],
  ["rust", ["Cargo.toml"], "rustc", ["--version"]],
];
const VERSION = /(\d+\.\d+(?:\.\d+)?)/u;

export const realSources: Sources = {
  async git(workspace) {
    // One probe: the diff counts ride along with the status read; a repository without commits has no HEAD to diff.
    const [out, numstat] = await Promise.all([
      git(["status", "--porcelain=v1", "--branch"], workspace),
      git(["diff", "--numstat", "HEAD"], workspace),
    ]);
    const state = out === null ? null : parseGit(out);
    return state === null ? null : { ...state, ...parseNumstat(numstat ?? "") };
  },
  async battery() {
    if (process.platform === "darwin") {
      const out = await run("pmset", ["-g", "batt"]);
      return out === null ? null : parsePmset(out);
    }
    return process.platform === "linux" ? sysfsBattery() : null;
  },
  async versions(workspace) {
    const found: Record<string, string> = {};
    await Promise.all(
      TOOLS.filter(([, markers]) => markers.some((name) => existsSync(join(workspace, name)))).map(
        async ([key, , file, args]) => {
          const version = VERSION.exec((await run(file, [...args], workspace)) ?? "")?.[1];
          if (version !== undefined) found[key] = version;
        },
      ),
    );
    return found;
  },
  load: () => ({ load1: loadavg()[0] ?? 0, cpus: cpus().length }),
};
