// A private operating-system home for every scenario, so nothing a scenario shows or reads comes from the real user's HOME
// (~/.claude, ~/.ssh/config, caches, ...). The real home path is kept to detect leaks.
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REAL_HOME = homedir();

/** HOME and the XDG dirs, all under `dir` (created). */
export function osEnv(dir) {
  const env = { HOME: dir };
  for (const [name, sub] of [
    ["XDG_CONFIG_HOME", ".config"],
    ["XDG_DATA_HOME", ".local/share"],
    ["XDG_CACHE_HOME", ".cache"],
    ["XDG_STATE_HOME", ".local/state"],
  ]) {
    env[name] = join(dir, sub);
    mkdirSync(env[name], { recursive: true });
  }
  return env;
}

export const removeOsHome = (dir) => rmSync(dir, { recursive: true, force: true });

/** Runs `start` (which forks synchronously from process.env, as startRuntime does) with `env` applied, then restores. */
export function withProcessEnv(env, start) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return start();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
  }
}

/**
 * The macOS NFS client writes "server <mount>:/: not responding" (wrapped at the window width) to the terminal of a process stuck on
 * an NFS mount (an ovnfs checkout under load); the mount's socket lives under the real home, but the
 * client did not draw it.
 */
const KERNEL_NFS_NOTICE = /^\s*server </u;

/** Lines of `text` that show the real home path (a leak). */
export const homeLeaks = (text) =>
  text.split("\n").filter((line) => line.includes(REAL_HOME) && !KERNEL_NFS_NOTICE.test(line));
