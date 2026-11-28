import { execFileSync } from "node:child_process";
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

function git(cwd: string, args: readonly string[]): Buffer | undefined {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd,
      timeout: 5000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
  } catch {
    return undefined;
  }
}

/** `*` inside a name, `**` across folders. */
export const globOf = (glob: string) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
      .replace(/\*\*\//gu, "\0")
      .replace(/\*\*/gu, "\u0001")
      .replace(/\*/gu, "[^/]*")
      .replaceAll("\0", "(?:.*/)?")
      .replaceAll("\u0001", ".*")}$`,
    "u",
  );

/** Files and folders by name: a path is ignored when any of its segments matches. */
export function ignorer(patterns: readonly string[]): (path: string) => boolean {
  const matchers = patterns.map((pattern) => globOf(pattern));
  return (path) => path.split("/").some((part) => matchers.some((re) => re.test(part)));
}

/** Tracked and untracked files git does not ignore; a plain walk (no dot folders) outside git. */
export function listing(workspace: string, limit: number): string[] {
  const listed = git(workspace, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (listed) return listed.toString("utf8").split("\0").filter(Boolean);
  const files: string[] = [];
  const walk = (dir: string) => {
    if (files.length > limit) return;
    let entries;
    try {
      entries = readdirSync(join(workspace, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith(".")) continue;
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  walk("");
  return files;
}

/** The text of a file, or undefined for a binary one. */
export function readText(file: string, bytes: number): string | undefined {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const length = readSync(fd, buffer, 0, bytes, 0);
    return buffer.subarray(0, Math.min(length, 4096)).includes(0)
      ? undefined
      : buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

export function stat(file: string) {
  try {
    const stats = statSync(file);
    return stats.isFile() ? { mtimeMs: stats.mtimeMs, size: stats.size } : undefined;
  } catch {
    return undefined;
  }
}
