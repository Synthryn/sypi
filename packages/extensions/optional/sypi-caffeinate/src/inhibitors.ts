import process from "node:process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { CaffeinateMode, InhibitorCommand } from "./types.ts";

export interface InhibitorDiscovery {
  readonly platform?: NodeJS.Platform;
  readonly environment?: NodeJS.ProcessEnv;
  readonly exists?: (path: string) => boolean;
  readonly wsl?: boolean;
}

const DEFAULT_DISCOVERY: InhibitorDiscovery = {
  platform: process.platform,
  environment: process.env,
};

export function getInhibitorCommand(
  mode: CaffeinateMode,
  discovery: InhibitorDiscovery = DEFAULT_DISCOVERY,
): InhibitorCommand | undefined {
  const environment = discovery.environment ?? process.env;
  const custom = environment["SYPI_CAFFEINATE_COMMAND"]?.trim();
  if (custom !== undefined && custom !== "") {
    const parts = splitArgv(custom);
    const command = parts?.[0];
    if (command !== undefined) {
      return {
        command,
        args: parts?.slice(1) ?? [],
        description: `custom inhibitor (${command})`,
        custom: true,
      };
    }
  }
  const platform = discovery.platform ?? process.platform;
  const exists = (command: string): boolean =>
    (discovery.exists ?? ((path: string): boolean => existsSync(path)))(command) ||
    commandExists(command, environment, platform);

  if (platform === "darwin" && exists("caffeinate")) {
    return unixCommand("caffeinate", macArgs(mode), `caffeinate (${modeLabel(mode)})`);
  }
  if (platform === "linux") {
    const wsl = discovery.wsl ?? isWsl(platform, discovery.exists);
    if (wsl) {
      const powershell = powershellCommand(mode, exists);
      if (powershell !== undefined) return powershell;
    }
    if (exists("systemd-inhibit")) {
      const what = mode === "sleep" ? "sleep" : "idle:sleep";
      return unixCommand(
        "systemd-inhibit",
        [
          `--what=${what}`,
          "--who=sypi",
          "--why=SyPi agent is running",
          "--mode=block",
          "sleep",
          "infinity",
        ],
        `systemd-inhibit (${modeLabel(mode)})`,
      );
    }
    if (exists("caffeinate")) {
      return unixCommand("caffeinate", macArgs(mode), `caffeinate (${modeLabel(mode)})`);
    }
  }
  if (platform === "win32") return powershellCommand(mode, exists);
  return undefined;
}

function unixCommand(
  command: string,
  args: readonly string[],
  description: string,
): InhibitorCommand {
  return { command, args, description };
}

function powershellCommand(
  mode: CaffeinateMode,
  exists: (command: string) => boolean,
): InhibitorCommand | undefined {
  const command = exists("powershell.exe")
    ? "powershell.exe"
    : exists("powershell")
      ? "powershell"
      : undefined;
  if (command === undefined) return undefined;
  return {
    command,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      powerScript(mode),
    ],
    description: `PowerShell keep-awake (${modeLabel(mode)})`,
    releaseOnStdinClose: true,
  };
}

function macArgs(mode: CaffeinateMode): readonly string[] {
  return mode === "sleep" ? ["-ims"] : ["-dimsu"];
}

function modeLabel(mode: CaffeinateMode): string {
  return mode === "sleep" ? "system awake" : "display awake";
}

function powerScript(mode: CaffeinateMode): string {
  const flags = mode === "sleep" ? "0x80000001" : "0x80000003";
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -Namespace SyPi -Name Power -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
    `$flags = [uint32]'${flags}'`,
    "$release = [uint32]'0x80000000'",
    "$stdin = [Console]::OpenStandardInput()",
    "$buffer = New-Object byte[] 1",
    "$readTask = $stdin.ReadAsync($buffer, 0, 1)",
    "try { while ($true) { [SyPi.Power]::SetThreadExecutionState($flags) | Out-Null; if ($readTask.Wait(30000)) { break } } } finally { [SyPi.Power]::SetThreadExecutionState($release) | Out-Null }",
  ].join("; ");
}

export function splitArgv(input: string): string[] | undefined {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  const characters = Array.from(input);
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    if (character === undefined) continue;
    if (character === "\\") {
      const next = characters[index + 1];
      const escapesNext =
        next !== undefined &&
        quote !== "'" &&
        (next === '"' || (quote === undefined && (next === "'" || /\s/u.test(next))));
      if (escapesNext) {
        current += next;
        index += 1;
      } else {
        current += character;
      }
      continue;
    }
    if ((character === '"' || character === "'") && quote === undefined) {
      quote = character;
      continue;
    }
    if (character === quote) {
      quote = undefined;
      continue;
    }
    if (/\s/u.test(character) && quote === undefined) {
      if (current !== "") {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (quote !== undefined) return undefined;
  if (current !== "") parts.push(current);
  return parts;
}

function commandExists(
  command: string,
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  const pathValue = environment["PATH"] ?? "";
  const extensions = platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  return pathValue
    .split(delimiter)
    .some((directory) =>
      extensions.some(
        (extension) => directory !== "" && existsSync(join(directory, `${command}${extension}`)),
      ),
    );
}

function isWsl(platform: NodeJS.Platform, exists?: (path: string) => boolean): boolean {
  if (platform !== "linux") return false;
  return (exists ?? existsSync)("/proc/sys/fs/binfmt_misc/WSLInterop");
}
