import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

/** A tool that has not taken the text by then is stopped, and the terminal is asked instead. */
const TOOL_MS = 2000;

/** The program that writes this machine's clipboard, or `undefined` where there is none to ask. */
export function clipboardTool(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): readonly [string, readonly string[]] | undefined {
  if (platform === "darwin") return ["/usr/bin/pbcopy", []];
  if (platform === "win32")
    return [join(env["SystemRoot"] ?? "C:\\Windows", "System32", "clip.exe"), []];
  if (env["WAYLAND_DISPLAY"]) return ["wl-copy", ["--type", "text/plain;charset=utf-8"]];
  if (env["DISPLAY"]) return ["xclip", ["-selection", "clipboard"]];
  return undefined;
}

/** Hands `text` to the tool; false when it is missing, fails or takes too long. */
export function writeWithTool(
  text: string,
  tool: readonly [string, readonly string[]] | undefined = clipboardTool(),
  timeoutMs: number = TOOL_MS,
): Promise<boolean> {
  if (tool === undefined) return Promise.resolve(false);
  const [file, args] = tool;
  return new Promise((resolve) => {
    const child = spawn(file, [...args], {
      // Outside the workspace: the tool takes nothing from the repository.
      cwd: homedir(),
      // pbcopy reads its input in the locale's encoding, which a bare environment leaves as ASCII.
      env: process.platform === "darwin" ? { ...process.env, LC_ALL: "en_US.UTF-8" } : process.env,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: timeoutMs,
      windowsHide: true,
    });
    child.on("error", () => resolve(false));
    // `exit`, not `close`: wl-copy and xclip leave a process behind that serves the clipboard.
    child.on("exit", (code) => resolve(code === 0));
    child.stdin.on("error", () => undefined); // a tool that quit early: its exit code decides
    // clip.exe reads UTF-16 when the text starts with its mark, and the console's code page otherwise.
    child.stdin.end(file.endsWith("clip.exe") ? Buffer.from(`\uFEFF${text}`, "utf16le") : text);
  });
}

/** How a copy reaches this machine's clipboard; the test setup replaces it, so no test overwrites the person's. */
export const systemClipboard: { current: (text: string) => Promise<boolean> } = {
  current: (text) => writeWithTool(text),
};
