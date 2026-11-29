import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import type { Battery, Git, Versions } from "./format.ts";

/** What the segments read from the machine; tests replace it. */
export interface Probes {
  git(): Promise<Git | null>;
  battery(): Promise<Battery | null>;
  versions(): Promise<Versions>;
  load(): { load1: number; cpus: number };
}

const run = (file: string, args: string[], cwd?: string) =>
  new Promise<string | null>((resolve) =>
    execFile(file, args, { cwd, timeout: 1500, maxBuffer: 1 << 20 }, (error, out) =>
      resolve(error ? null : String(out)),
    ),
  );

/** `git status --porcelain=v1 --branch`: the first line names the branch, each other line is a change. */
export function parseGit(out: string): Git | null {
  const [head = "", ...rest] = out.split("\n");
  const match = /^## (?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.|\s|$)/u.exec(head);
  if (!match?.[1]) return null;
  const detached = head.slice(3).startsWith("HEAD (no branch)");
  return {
    branch: detached ? "detached" : match[1],
    dirty: rest.filter((l) => l !== "").length,
  };
}

/** `pmset -g batt` on macOS: `-InternalBattery-0 (id=1)  82%; discharging; 4:21 remaining`. */
export function parsePmset(out: string): Battery | null {
  const match = /(\d{1,3})%;\s*([a-z ]+)/iu.exec(out);
  if (!match?.[1] || !match[2]) return null;
  return {
    percent: Number(match[1]),
    charging: !/^discharging/iu.test(match[2]),
  };
}

function sysfsBattery(): Battery | null {
  const root = "/sys/class/power_supply";
  try {
    const name = readdirSync(root).find((entry) => entry.startsWith("BAT"));
    if (!name) return null;
    const percent = Number(readFileSync(join(root, name, "capacity"), "utf8"));
    const status = readFileSync(join(root, name, "status"), "utf8").trim();
    return Number.isFinite(percent) ? { percent, charging: status !== "Discharging" } : null;
  } catch {
    return null;
  }
}

const VERSION = /(\d+\.\d+(?:\.\d+)?)/u;
export function realProbes(workspace: string): Probes {
  const has = (...names: string[]) => names.some((name) => existsSync(join(workspace, name)));
  return {
    async git() {
      const out = await run("git", ["status", "--porcelain=v1", "--branch"], workspace);
      return out === null ? null : parseGit(out);
    },
    async battery() {
      if (process.platform === "darwin") {
        const out = await run("pmset", ["-g", "batt"]);
        return out === null ? null : parsePmset(out);
      }
      return process.platform === "linux" ? sysfsBattery() : null;
    },
    async versions() {
      const node = has("package.json", ".nvmrc", ".node-version")
        ? VERSION.exec((await run("node", ["--version"], workspace)) ?? "")?.[1]
        : undefined;
      const python = has(
        "pyproject.toml",
        "requirements.txt",
        ".python-version",
        "setup.py",
        "Pipfile",
      )
        ? VERSION.exec((await run("python3", ["--version"], workspace)) ?? "")?.[1]
        : undefined;
      return { ...(node ? { node } : {}), ...(python ? { python } : {}) };
    },
    load: () => ({ load1: loadavg()[0] ?? 0, cpus: cpus().length }),
  };
}
