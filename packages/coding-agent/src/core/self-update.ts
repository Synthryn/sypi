import { type ChildProcess, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type InstallChannel = "npm" | "brew" | "install-script" | "unknown";

export interface SelfUpdateOptions {
  /** Resolved path of the running sypi entry (default: realpathSync(process.argv[1]) when available). */
  readonly entryPath?: string;
  /** Home directory (default: os.homedir()). */
  readonly home?: string;
  /** Probe runner for channel detection; default wraps child_process spawn. Returns { code, stdout } — treat spawn failure (ENOENT) as code 1. */
  readonly run?: (
    command: string,
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string }>;
}

export interface SelfUpdateRunOptions {
  /** Spawn for the actual upgrade; receives argv and returns the child exit code. Must use stdio: "inherit" so the user sees npm/brew/curl output. */
  readonly spawn?: (command: string, args: readonly string[]) => Promise<number>;
}

const NPM_UPDATE_COMMAND = "npm install -g @synthryn/sypi-coding-agent@latest";
const BREW_UPDATE_COMMAND = "brew upgrade Synthryn/homebrew-sypi/sypi";
const INSTALL_SCRIPT_UPDATE_COMMAND = "curl -fsSL https://synthryn.com/sypi/install | sh";

type UpdateChannel = Exclude<InstallChannel, "unknown">;

function runProbe(
  command: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ code: 1, stdout: "" });
      return;
    }
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.once("error", () => {
      resolve({ code: 1, stdout });
    });
    child.once("close", (code) => {
      resolve({ code: code ?? 1, stdout });
    });
  });
}

export async function detectInstallChannel(options?: SelfUpdateOptions): Promise<InstallChannel> {
  const run = options?.run ?? runProbe;
  const home = options?.home ?? homedir();
  const rawEntryPath = options?.entryPath ?? process.argv[1] ?? "";
  let entryPath = rawEntryPath;
  try {
    entryPath = realpathSync(rawEntryPath);
  } catch {
    entryPath = rawEntryPath;
  }
  if (entryPath === "") {
    return "unknown";
  }

  const npmPrefixResult = await run("npm", ["prefix", "-g"]);
  if (npmPrefixResult.code === 0) {
    const prefix = npmPrefixResult.stdout.trim();
    const npmLibModules = join(prefix, "lib", "node_modules");
    const npmModules = join(prefix, "node_modules");
    if (entryPath.includes(npmLibModules) || entryPath.includes(npmModules)) {
      return "npm";
    }
  }

  const brewPrefixResult = await run("brew", ["--prefix", "sypi"]);
  if (brewPrefixResult.code === 0) {
    return "brew";
  }

  if (entryPath === join(home, ".local", "bin", "sypi")) {
    return "install-script";
  }

  return "unknown";
}

export function selfUpdateCommand(channel: UpdateChannel): string {
  switch (channel) {
    case "npm":
      return NPM_UPDATE_COMMAND;
    case "brew":
      return BREW_UPDATE_COMMAND;
    case "install-script":
      return INSTALL_SCRIPT_UPDATE_COMMAND;
  }
}

export function allSelfUpdateCommands(): readonly string[] {
  return [NPM_UPDATE_COMMAND, BREW_UPDATE_COMMAND, INSTALL_SCRIPT_UPDATE_COMMAND];
}

function spawnInherit(command: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command, [...args], { stdio: ["inherit", "inherit", "inherit"] });
    } catch {
      resolve(1);
      return;
    }
    child.once("error", () => {
      resolve(1);
    });
    child.once("close", (code) => {
      resolve(code ?? 1);
    });
  });
}

export async function runSelfUpdate(
  channel: UpdateChannel,
  options?: SelfUpdateRunOptions,
): Promise<{ ok: boolean; code: number }> {
  const spawnFn = options?.spawn ?? spawnInherit;
  let code: number;
  switch (channel) {
    case "npm":
      code = await spawnFn("npm", ["install", "-g", "@synthryn/sypi-coding-agent@latest"]);
      break;
    case "brew":
      code = await spawnFn("brew", ["upgrade", "Synthryn/homebrew-sypi/sypi"]);
      break;
    case "install-script":
      code = await spawnFn("sh", ["-c", INSTALL_SCRIPT_UPDATE_COMMAND]);
      break;
  }
  return { ok: code === 0, code };
}
