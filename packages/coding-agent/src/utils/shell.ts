import { existsSync, readFileSync, readdirSync } from "node:fs";
import { delimiter } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { getBinDir } from "../config.ts";
import { fallbackNotice } from "./fallback-notice.ts";

export interface ShellConfig {
  shell: string;
  args: string[];
  commandTransport?: "argv" | "stdin";
  /** Present only when normal Bash execution has degraded to POSIX sh. */
  notice?: string;
}

function isLegacyWslBashPath(path: string): boolean {
  const normalized = path.replace(/\//g, "\\").toLowerCase();
  return /^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/.test(normalized);
}

function getBashShellConfig(shell: string): ShellConfig {
  return isLegacyWslBashPath(shell)
    ? { shell, args: ["-s"], commandTransport: "stdin" }
    : { shell, args: ["-c"] };
}

/**
 * Memoized per-process lookup of bash on PATH (spawnSync of which/where is
 * expensive and PATH does not change within a process).
 */
const bashPathCache = new Map<string, string | null>();

function findBashOnPath(): string | null {
  const cacheKey = process.platform === "win32" ? "where:bash.exe" : "which:bash";
  const cached = bashPathCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let found: string | null = null;
  if (process.platform === "win32") {
    // Windows: Use 'where' and verify file exists (where can return non-existent paths)
    try {
      const result = spawnSync("where", ["bash.exe"], {
        encoding: "utf-8",
        timeout: 5000,
        windowsHide: true,
      });
      if (result.status === 0 && result.stdout) {
        const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
        if (firstMatch && existsSync(firstMatch)) {
          found = firstMatch;
        }
      }
    } catch {
      // Safe-silent: final POSIX-sh fallback carries its user-visible notice.
    }
  } else {
    // Unix: Use 'which' and trust its output (handles Termux and special filesystems)
    try {
      const result = spawnSync("which", ["bash"], { encoding: "utf-8", timeout: 5000 });
      if (result.status === 0 && result.stdout) {
        const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
        if (firstMatch) {
          found = firstMatch;
        }
      }
    } catch {
      // Safe-silent: final POSIX-sh fallback carries its user-visible notice.
    }
  }
  bashPathCache.set(cacheKey, found);
  return found;
}

/**
 * Resolve shell configuration based on platform and an optional explicit shell path.
 * Resolution order:
 * 1. User-specified shellPath
 * 2. On Windows: Git Bash in known locations, then bash on PATH
 * 3. On Unix: /bin/bash, then bash on PATH, then fallback to sh
 */
export function getShellConfig(customShellPath?: string): ShellConfig {
  // 1. Check user-specified shell path
  if (customShellPath) {
    if (existsSync(customShellPath)) {
      return getBashShellConfig(customShellPath);
    }
    throw new Error(`Custom shell path not found: ${customShellPath}`);
  }

  if (process.platform === "win32") {
    // 2. Try Git Bash in known locations
    const paths: string[] = [];
    const programFiles = process.env["ProgramFiles"];
    if (programFiles) {
      paths.push(`${programFiles}\\Git\\bin\\bash.exe`);
    }
    const programFilesX86 = process.env["ProgramFiles(x86)"];
    if (programFilesX86) {
      paths.push(`${programFilesX86}\\Git\\bin\\bash.exe`);
    }

    for (const path of paths) {
      if (existsSync(path)) {
        return getBashShellConfig(path);
      }
    }

    // 3. Fallback: search bash.exe on PATH (Cygwin, MSYS2, WSL, etc.)
    const bashOnPath = findBashOnPath();
    if (bashOnPath) {
      return getBashShellConfig(bashOnPath);
    }

    throw new Error(
      `No bash shell found. Options:\n` +
        `  1. Install Git for Windows: https://git-scm.com/download/win\n` +
        `  2. Add your bash to PATH (Cygwin, MSYS2, etc.)\n` +
        "  3. Set shellPath in settings.json\n\n" +
        `Searched Git Bash in:\n${paths.map((p) => `  ${p}`).join("\n")}`,
    );
  }

  // Unix: try /bin/bash, then bash on PATH, then fallback to sh
  if (existsSync("/bin/bash")) {
    return getBashShellConfig("/bin/bash");
  }

  const bashOnPath = findBashOnPath();
  if (bashOnPath) {
    return getBashShellConfig(bashOnPath);
  }

  return {
    shell: "sh",
    args: ["-c"],
    notice: fallbackNotice(
      "bash shell",
      "commands run with POSIX sh",
      "install bash or configure shellPath to restore Bash behavior",
    ),
  };
}

const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i;

function mergeShellEnv(
  base: NodeJS.ProcessEnv,
  overrides: Readonly<NodeJS.ProcessEnv> | undefined,
): NodeJS.ProcessEnv {
  if (overrides === undefined) return base;
  if (process.platform !== "win32") {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) Reflect.deleteProperty(base, key);
      else base[key] = value;
    }
    return base;
  }

  for (const [key, value] of Object.entries(overrides)) {
    for (const inheritedKey of Object.keys(base)) {
      if (inheritedKey.toLowerCase() === key.toLowerCase()) {
        Reflect.deleteProperty(base, inheritedKey);
      }
    }
    if (value !== undefined) base[key] = value;
  }
  return base;
}

export function getShellEnv(overrides?: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const binDir = getBinDir();
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      !SENSITIVE_ENV_PATTERN.test(key) &&
      !key.toUpperCase().startsWith("SYPI_")
    ) {
      env[key] = value;
    }
  }

  const currentPath = env[pathKey] ?? "";
  const pathEntries = currentPath.split(delimiter).filter(Boolean);
  const hasBinDir = pathEntries.includes(binDir);
  const updatedPath = hasBinDir
    ? currentPath
    : [binDir, currentPath].filter(Boolean).join(delimiter);
  env[pathKey] = updatedPath;

  return mergeShellEnv(env, overrides);
}

/**
 * Sanitize binary output for display/storage.
 * Removes characters that crash string-width or cause display issues:
 * - Control characters (except tab, newline, carriage return)
 * - Lone surrogates
 * - Unicode Format characters (crash string-width due to a bug)
 * - Characters with undefined code points
 */
export function sanitizeBinaryOutput(str: string): string {
  // Use Array.from to properly iterate over code points (not code units)
  // This handles surrogate pairs correctly and catches edge cases where
  // codePointAt() might return undefined
  return Array.from(str)
    .filter((char) => {
      // Filter out characters that cause string-width to crash
      // This includes:
      // - Unicode format characters
      // - Lone surrogates (already filtered by Array.from)
      // - Control chars except \t \n \r
      // - Characters with undefined code points

      const code = char.codePointAt(0);

      // Skip if code point is undefined (edge case with invalid strings)
      if (code === undefined) return false;

      // Allow tab, newline, carriage return
      if (code === 0x09 || code === 0x0a || code === 0x0d) return true;

      // Filter out control characters (0x00-0x1F, except 0x09, 0x0a, 0x0x0d)
      if (code <= 0x1f) return false;

      // Filter out Unicode format characters
      if (code >= 0xfff9 && code <= 0xfffb) return false;

      return true;
    })
    .join("");
}

/**
 * Detached child processes must be tracked so they can be killed on parent
 * shutdown signals (SIGHUP/SIGTERM).
 */
const trackedDetachedChildPids = new Set<number>();

export const PROCESS_TREE_TERMINATION_GRACE_MS = 250;

export interface ProcessTreeTerminationOptions {
  graceMs?: number;
  platform?: NodeJS.Platform;
  isAlive?: (pid: number) => boolean;
  sendSignal?: (pid: number, signal: NodeJS.Signals) => void;
  sleep?: (ms: number) => Promise<void>;
}

export function trackDetachedChildPid(pid: number): void {
  trackedDetachedChildPids.add(pid);
}

export function untrackDetachedChildPid(pid: number): void {
  trackedDetachedChildPids.delete(pid);
}

export function killTrackedDetachedChildren(): void {
  for (const pid of trackedDetachedChildPids) {
    killProcessTree(pid);
  }
  trackedDetachedChildPids.clear();
}

function isProcessTreeAlive(pid: number, platform: NodeJS.Platform): boolean {
  if (pid <= 0) return false;
  if (platform === "win32") {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  try {
    process.kill(-pid, 0);
    if (platform === "linux" && linuxGroupHasLiveMembers(pid) === false) return false;
    return true;
  } catch {
    return false;
  }
}

function linuxGroupHasLiveMembers(processGroupId: number): boolean | undefined {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return undefined;
  }

  let matched = false;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      if (close < 0) continue;
      const fields = stat
        .slice(close + 2)
        .trim()
        .split(/\s+/);
      if (fields[2] !== String(processGroupId)) continue;
      matched = true;
      if (fields[0] !== "Z" && fields[0] !== "X") return true;
    } catch {
      // A process can disappear between the directory read and stat read.
    }
  }
  return matched ? false : undefined;
}

async function waitForProcessTreeExit(
  pid: number,
  graceMs: number,
  isAlive: (pid: number) => boolean,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  const deadline = Date.now() + graceMs;
  while (isAlive(pid)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await sleep(Math.min(15, remaining));
  }
  return true;
}

/** Terminate a detached process tree and wait until no tree member remains. */
export async function terminateProcessTree(
  pid: number,
  options: ProcessTreeTerminationOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const graceMs = options.graceMs ?? PROCESS_TREE_TERMINATION_GRACE_MS;
  const isAlive =
    options.isAlive ?? ((candidatePid: number) => isProcessTreeAlive(candidatePid, platform));
  const sendSignal =
    options.sendSignal ??
    ((candidatePid: number, signal: NodeJS.Signals) =>
      signalProcessTree(candidatePid, signal, platform));
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  if (!isAlive(pid)) return;
  sendSignal(pid, "SIGTERM");
  if (await waitForProcessTreeExit(pid, graceMs, isAlive, sleep)) return;

  sendSignal(pid, "SIGKILL");
  if (!(await waitForProcessTreeExit(pid, graceMs, isAlive, sleep))) {
    throw new Error("process tree did not quiesce after SIGKILL");
  }
}

function signalProcessTree(pid: number, signal: NodeJS.Signals, platform: NodeJS.Platform): void {
  if (pid <= 0) return;
  if (platform === "win32") {
    killProcessTree(pid);
    return;
  }

  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // The process tree already exited.
    }
  }
}

/**
 * Kill a process and all its children (cross-platform)
 */
export function killProcessTree(pid: number): void {
  if (process.platform === "win32") {
    // Use taskkill on Windows to kill process tree
    try {
      spawn("taskkill", ["/F", "/T", "/PID", String(pid)], {
        stdio: "ignore",
        detached: true,
        windowsHide: true,
      });
    } catch {
      // Ignore errors if taskkill fails
    }
  } else {
    // Use SIGKILL on Unix/Linux/Mac
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Fallback to killing just the child if process group kill fails
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Process already dead
      }
    }
  }
}
