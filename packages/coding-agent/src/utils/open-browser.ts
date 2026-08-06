import { spawn } from "node:child_process";

/**
 * The launcher argv for `target`, or undefined when its scheme is refused.
 *
 * This intentionally never invokes a shell. On Windows, do not use
 * `cmd /c start`: cmd.exe re-parses metacharacters (&, |, ^, ...) before
 * `start` runs, which would make attacker-controlled URLs injectable.
 *
 * Only http and https are launched. Every caller's target is named by whatever
 * server the user is signing in to, and a launch takes no click: `open` and
 * `xdg-open` hand `file://` and any registered custom scheme to their handler,
 * which is a program start the user never asked for. A refused target is still
 * shown to the user, who can open it themselves.
 */
export function browserLaunchCommand(target: string): [string, string[]] | undefined {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;

  return process.platform === "darwin"
    ? ["open", [target]]
    : process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", target]]
      : ["xdg-open", [target]];
}

/** Open an http(s) URL in the platform browser, best-effort. */
export function openBrowser(target: string): void {
  const command = browserLaunchCommand(target);
  if (command === undefined) return;
  const [cmd, args] = command;

  // spawn reports launcher failures (for example, missing xdg-open) via an
  // error event. Browser launch is best-effort: callers still present the target
  // to the user, so keep the launcher failure from becoming a process crash.
  spawn(cmd, args, { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}
