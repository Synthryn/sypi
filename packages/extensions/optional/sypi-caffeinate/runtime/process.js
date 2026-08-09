import { spawn } from "node:child_process";
import process from "node:process";
export const liveProcessFactory = {
  spawn: (command, args, options) => spawn(command, [...args], options),
};
export function startInhibitor(command, factory, onError, onExit) {
  const child = factory.spawn(command.command, command.args, {
    detached: false,
    shell: false,
    stdio: [command.releaseOnStdinClose ? "pipe" : "ignore", "ignore", "ignore"],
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
