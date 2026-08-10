import { spawn } from "node:child_process";

export interface TmuxVersion {
  readonly major: number;
  readonly minor: number;
}

export type TmuxCommandRunner = (args: readonly string[]) => Promise<string | undefined>;

export interface TmuxKeyboardCheckOptions {
  readonly tmuxEnvironment?: string;
  readonly runTmux?: TmuxCommandRunner;
}

export function parseTmuxVersion(output: string | undefined): TmuxVersion | undefined {
  if (!output) return undefined;
  const match = /tmux\s+(?:next-)?(\d+)\.(\d+)/i.exec(output);
  if (!match?.[1] || !match[2]) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

function supportsCsiU(version: TmuxVersion | undefined): boolean {
  if (!version) return false;
  return version.major > 3 || (version.major === 3 && version.minor >= 5);
}

/** Runs one bounded tmux query; an absent or unreachable tmux is not an error. */
export function runTmuxCommand(args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    const proc = spawn("tmux", [...args], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    let settled = false;
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => {
      proc.kill();
      finish(undefined);
    }, 2000);

    proc.stdout?.on("data", (data) => {
      stdout += data.toString();
    });
    proc.on("error", () => {
      clearTimeout(timer);
      finish(undefined);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0 ? stdout.trim() : undefined);
    });
  });
}

export async function checkTmuxKeyboardSetup(
  options: TmuxKeyboardCheckOptions = {},
): Promise<string | undefined> {
  const tmuxEnvironment = options.tmuxEnvironment ?? process.env["TMUX"];
  if (!tmuxEnvironment) return undefined;
  const runTmux = options.runTmux ?? runTmuxCommand;

  const [extendedKeys, extendedKeysFormat, versionOutput] = await Promise.all([
    runTmux(["show", "-gv", "extended-keys"]),
    runTmux(["show", "-gv", "extended-keys-format"]),
    runTmux(["-V"]),
  ]);

  if (extendedKeys === undefined) return undefined;
  if (extendedKeys !== "on" && extendedKeys !== "always") {
    return "tmux extended-keys is off. Modified Enter keys may not work. Add `set -g extended-keys on` to ~/.tmux.conf and restart tmux.";
  }

  if (extendedKeysFormat === "xterm" && supportsCsiU(parseTmuxVersion(versionOutput))) {
    return "tmux extended-keys-format is xterm. SyPi works best with csi-u on tmux 3.5 or later. Add `set -g extended-keys-format csi-u` to ~/.tmux.conf and restart tmux.";
  }

  return undefined;
}
