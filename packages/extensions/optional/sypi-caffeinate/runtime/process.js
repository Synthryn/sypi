import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import process from "node:process";
export const liveProcessFactory = {
  spawn: (command, args, options) => spawn(command, [...args], options),
};
const POSIX_ENVIRONMENT_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
];
const WINDOWS_ENVIRONMENT_KEYS = ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"];
function environmentValue(environment, key, caseInsensitive) {
  if (!caseInsensitive) return environment[key];
  const found = Object.entries(environment).find(([candidate]) => candidate.toUpperCase() === key);
  return found?.[1];
}
export function inhibitorEnvironment(platform, environment) {
  const keys = platform === "win32" ? WINDOWS_ENVIRONMENT_KEYS : POSIX_ENVIRONMENT_KEYS;
  const safe = {};
  for (const key of keys) {
    const value = environmentValue(environment, key, platform === "win32");
    if (value !== undefined) safe[key] = value;
  }
  return safe;
}
export function startInhibitor(command, factory, onError, onExit, runtime = {}) {
  const platform = runtime.platform ?? process.platform;
  const child = factory.spawn(command.command, command.args, {
    cwd: tmpdir(),
    detached: false,
    env: inhibitorEnvironment(platform, runtime.environment ?? process.env),
    shell: false,
    stdio: [command.releaseOnStdinClose ? "pipe" : "ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  child.once("error", onError);
  child.once("exit", onExit);
  return child;
}
export function stopInhibitor(child, command) {
  child.removeAllListeners("error");
  child.removeAllListeners("exit");
  if (child.killed) return;
  if (command?.releaseOnStdinClose && child.stdin !== null && !child.stdin.destroyed) {
    child.stdin.end();
    return;
  }
  child.kill(process.platform === "win32" ? undefined : "SIGTERM");
}
