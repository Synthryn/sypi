import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { basename, win32 } from "node:path";
import { PATH_ONLY_LOOKUP } from "../../../protocol/src/program-lookup.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/** What command execution reads from the machine it runs on. */
export interface CommandHost {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The canonical path of an existing file; undefined otherwise. */
  readonly file: (path: string) => string | undefined;
  /** The output of a program that comes with Windows. */
  readonly output: (program: string, args: readonly string[]) => string;
}

function canonicalFile(path: string): string | undefined {
  try {
    const real = realpathSync.native(path);
    return statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

const machine: CommandHost = {
  platform: process.platform,
  env: process.env,
  file: canonicalFile,
  output: (program, args) =>
    execFileSync(program, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
      windowsHide: true,
    }),
};

let host = machine;
let gitShell: string | undefined;

/** Stands in another machine for tests; no argument restores this one. */
export function setCommandHost(next?: Partial<CommandHost>): void {
  host = next === undefined ? machine : { ...machine, ...next };
  gitShell = undefined;
}

export const commandHost = (): CommandHost => host;
export const runsWindows = (): boolean => host.platform === "win32";

/**
 * A program name as Windows finds it: any letter case, `.exe` or `.com` optional, trailing dots and
 * spaces dropped.
 */
export function windowsProgramName(path: string): string {
  return win32
    .basename(path)
    .toLowerCase()
    .replace(/[. ]+$/u, "")
    .replace(/\.(?:exe|com)$/u, "");
}

/** The name a command word is recognised by: its file name, folded the Windows way on Windows. */
export function programName(path: string): string {
  return runsWindows() ? windowsProgramName(path) : basename(path);
}

/**
 * Whether Windows would contact another machine (or open a device) just to look at `path`. Doing so
 * can send the user's login response there, so it must not happen before the user agrees.
 */
export const networkPath = (path: string): boolean =>
  runsWindows() && /^[\\/](?:[\\/]|\?\?)/u.test(path);

/** The Windows folder, from the runtime's own environment. */
export function systemRoot(): string | undefined {
  const root = host.env["SystemRoot"];
  return root !== undefined && win32.isAbsolute(root) ? root : undefined;
}

/** Windows' own `bash.exe` and `wsl.exe` start Linux, whose processes nothing here can end. */
export function startsWsl(executable: string): boolean {
  if (!runsWindows()) return false;
  const name = windowsProgramName(executable);
  return (
    name === "wsl" || (name === "bash" && /[\\/](?:system32|windowsapps)[\\/]/iu.test(executable))
  );
}

export const NO_GIT_BASH =
  "Git for Windows was not found. Install it for all users (https://git-scm.com/download/win), then try again.";

/** Git's `InstallPath` under HKLM, which only an administrator can write. */
function registeredGit(): string | undefined {
  const root = systemRoot();
  if (root === undefined) return undefined;
  try {
    const text = host.output(win32.join(root, "System32", "reg.exe"), [
      "query",
      "HKLM\\SOFTWARE\\GitForWindows",
      "/v",
      "InstallPath",
      "/reg:64",
    ]);
    return /^\s*InstallPath\s+REG_SZ\s+(.+?)\s*$/imu.exec(text)?.[1];
  } catch {
    return undefined;
  }
}

function gitBash(): string | undefined {
  const installed = [host.env["ProgramW6432"], host.env["ProgramFiles"]].map((folder) =>
    folder === undefined ? undefined : win32.join(folder, "Git"),
  );
  // The registry is read only when Program Files has no Git.
  for (const folder of [...installed, registeredGit]) {
    const git = typeof folder === "function" ? folder() : folder;
    if (git === undefined || !win32.isAbsolute(git)) continue;
    const found = host.file(win32.join(git, "bin", "bash.exe"));
    if (found !== undefined && !startsWsl(found)) return found;
  }
  return undefined;
}

/**
 * The shell a command line runs in: `/bin/sh`, or Git for Windows' bash from a trusted place (never
 * PATH, the project folder or WSL). `why` says why there is none.
 */
export function commandShell(): { readonly path: string } | { readonly why: string } {
  if (!runsWindows()) return { path: realpathSync("/bin/sh") };
  gitShell ??= gitBash();
  return gitShell === undefined ? { why: NO_GIT_BASH } : { path: gitShell };
}

/**
 * The program `--allow-command` names. On Windows `/bin/sh` stands for the trusted shell; without Git
 * for Windows there is none to allow, and the command tool still runs other programs.
 */
export function allowedProgram(path: string): string | undefined {
  if (!runsWindows() || path !== "/bin/sh") return realPath(path);
  const shell = commandShell();
  return "path" in shell ? shell.path : undefined;
}

/**
 * What Windows programs need to start. libuv adds SystemDrive, SystemRoot, TEMP, USERPROFILE,
 * USERNAME, USERDOMAIN, HOMEDRIVE, HOMEPATH, LOGONSERVER and windir to every process by itself.
 */
const WINDOWS_VARIABLES = ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "TEMP", "TMP"];

/**
 * Git bash rewrites arguments that look like POSIX paths (`/c` becomes a folder), so what runs would
 * differ from what was approved: off. `MSYS=noglob` is no part of this: it also stops Git bash
 * reading escaped quotes. `gitBashArguments` keeps it from expanding what it is handed.
 */
const AS_WRITTEN = { MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" };

/** Git for Windows' runtime silently drops what an argument has after about 8,186 characters. */
const GIT_BASH_ARGUMENT_BYTES = 8_000;
/** Windows allows a variable 32,767 characters. */
const WINDOWS_VARIABLE_LENGTH = 32_000;
const LONG_SCRIPT = "SYPI_COMMAND_SCRIPT";

/** Arguments already quoted for the program that reads them, and that program when it changes. */
export type QuotedArguments =
  | {
      readonly executable?: string;
      readonly argv: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
    }
  | { readonly why: string };

export const isBatchFile = (path: string): boolean => /\.(?:cmd|bat)[. ]*$/iu.test(path);

/** cmd expands `%` and `!` even inside quotes, and a `"` or a line break ends the quoted text. */
const BATCH_UNSAFE = /["%!\p{Cc}]/u;
/** cmd reads at most 8,191 characters of a line; the batch file's own words need the rest. */
const BATCH_LINE_LENGTH = 8_000;

/**
 * A batch file (`npx.cmd`) starts only through `cmd.exe`, which reads the line again, and once more
 * where the file passes `%*` on. Every word is quoted, so `& | < > ^ ( )` stay text both times;
 * what quotes cannot hold is refused. A file that unquotes its arguments (`%~1`) reads them itself.
 */
export function batchArguments(file: string, argv: readonly string[]): QuotedArguments {
  const root = systemRoot();
  if (root === undefined)
    return { why: "A batch file needs cmd.exe, and SystemRoot does not say where Windows is." };
  const words = [file, ...argv];
  const bad = words.findIndex((word) => BATCH_UNSAFE.test(word));
  if (bad >= 0)
    return {
      why: `${bad === 0 ? "The path of this batch file" : `Argument ${bad} of this batch file`} holds %, !, a double quote or a control character, which cmd.exe cannot be given safely. Start the program it runs (for example node.exe) instead.`,
    };
  // The program at the end reads `\"` as a quote, so trailing backslashes are doubled.
  const line = `"${words.map((word) => `"${word.replace(/\\+$/u, "$&$&")}"`).join(" ")}"`;
  if (line.length > BATCH_LINE_LENGTH)
    return { why: "These arguments are too long for cmd.exe, which runs this batch file." };
  return {
    executable: win32.join(root, "System32", "cmd.exe"),
    // /d: no AutoRun. /v:off: `!` stays text. /s: only the outer quotes are removed.
    argv: ["/d", "/e:on", "/v:off", "/s", "/c", line],
  };
}

/**
 * The arguments quoted for a program of Git for Windows' own runtime, which splits its command line
 * by other rules than Windows programs do; undefined when Node's own quoting is right. A script too
 * long for an argument goes in a variable that is gone before the script starts; anything else too
 * long is refused (`why`), because only its first part would run.
 */
export function gitBashArguments(
  executable: string,
  argv: readonly string[],
): QuotedArguments | undefined {
  if (!runsWindows()) return undefined;
  const path = executable.replaceAll("/", "\\");
  const shell = /(?:^|\\)(?:ba)?sh(?:\.exe)?$/iu.test(path);
  if (!shell && !/\\usr\\bin\\[^\\]+$/iu.test(path)) return undefined;
  const quoted = quoteForGitBash(argv);
  if (Buffer.byteLength(quoted.join(" ")) <= GIT_BASH_ARGUMENT_BYTES) return { argv: quoted };
  const script = argv[1];
  if (!shell || argv.length !== 2 || argv[0] !== "-c" || script === undefined)
    return { why: "These arguments are too long for Git bash on Windows. Put them in a file." };
  if (script.length > WINDOWS_VARIABLE_LENGTH)
    return { why: "This command is too long for Windows. Put it in a script file and run that." };
  return {
    argv: quoteForGitBash(["-c", `eval "unset ${LONG_SCRIPT}; $${LONG_SCRIPT}"`]),
    env: { [LONG_SCRIPT]: script },
  };
}

function quoteForGitBash(argv: readonly string[]): string[] {
  return argv.map((value) => {
    const quoted = `"${value.replaceAll(/["\\]/gu, "\\$&")}"`;
    // After a drive letter in first place it would read backslashes literally; '' hides the letter.
    return /^[a-z]:/iu.test(value) ? `''${quoted}` : quoted;
  });
}

/** The variables Windows adds to a command's environment; nothing elsewhere. */
export function windowsEnvironment(
  values: Readonly<Record<string, string | undefined>> = host.env,
): Record<string, string> {
  if (!runsWindows()) return {};
  const env: Record<string, string> = { ...AS_WRITTEN, ...PATH_ONLY_LOOKUP };
  for (const name of WINDOWS_VARIABLES) {
    const value = values[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
