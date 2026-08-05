import { spawn } from "node:child_process";

/**
 * Open an http(s) URL in the platform browser.
 *
 * This intentionally never invokes a shell. On Windows, do not use
 * `cmd /c start`: cmd.exe re-parses metacharacters (&, |, ^, ...) before
 * `start` runs, which would make attacker-controlled URLs injectable.
 *
 * Only http and https are launched. The one caller is the login dialog, whose
 * target is named by whatever server the user is signing in to, and a launch
 * takes no click: `open` and `xdg-open` hand `file://` and any registered custom
 * scheme to their handler, which is a program start the user never asked for.
 * A refused target is still shown in the dialog for the user to open themselves.
 */
export function openBrowser(target: string): void {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  const [cmd, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [target]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", target]]
        : ["xdg-open", [target]];

  // spawn reports launcher failures (for example, missing xdg-open) via an
  // error event. Browser launch is best-effort: callers still present the target
  // to the user, so keep the launcher failure from becoming a process crash.
  spawn(cmd, args, { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}
