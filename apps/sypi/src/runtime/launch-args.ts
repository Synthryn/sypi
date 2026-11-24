import { existsSync } from "node:fs";

const USAGE =
  "usage: sypi [--state-directory <dir>] [--workspace <dir>] [--config <file.toml>] [--theme <id>] [--fixture-provider] [--fixture <script>] [--fixture-approval auto|manual]";

export interface Arguments {
  readonly stateDirectory: string | undefined;
  readonly workspace: string | undefined;
  readonly config: string | undefined;
  readonly theme: string | undefined;
  /** Run against a scripted fixture runtime instead of a provider-backed one. */
  readonly fixture: string | undefined;
  /** `manual` leaves the fixture's approvals for the person; `auto` (default) answers them after a moment. */
  readonly fixtureApproval: string | undefined;
  /** Start the runtime with its deterministic private provider instead of a configured one. */
  readonly fixtureProvider: boolean;
}

export { USAGE };

export function parseArguments(args: readonly string[]): Arguments {
  const found: Record<string, string> = {};
  let fixtureProvider = false;
  const flags = [
    "--state-directory",
    "--workspace",
    "--config",
    "--theme",
    "--fixture",
    "--fixture-approval",
  ];
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? "";
    if (flag === "--fixture-provider") {
      if (fixtureProvider) throw new Error(USAGE);
      fixtureProvider = true;
      index -= 1; // a switch: it takes no value
      continue;
    }
    const value = args[index + 1];
    if (!flags.includes(flag) || value === undefined || value.startsWith("--") || flag in found) {
      throw new Error(USAGE);
    }
    found[flag] = value;
  }
  return {
    stateDirectory: found["--state-directory"],
    workspace: found["--workspace"],
    config: found["--config"],
    theme: found["--theme"],
    fixture: found["--fixture"],
    fixtureApproval: found["--fixture-approval"],
    fixtureProvider,
  };
}

/** What the agent may ask the runtime for; each use still asks the person. */
export interface ToolAccess {
  /** Workspace directory (relative) whose files may be read and edited; empty for none. */
  readonly files: string;
  /** Workspace directory (relative) where files may be created or replaced; empty for none. */
  readonly fileWrites: string;
  /** Absolute paths of the programs that may be run; one that is not installed is left out. */
  readonly commands: readonly string[];
  readonly commandApproval: string;
}

/** The runtime's own arguments: the early launch and the normal attach must agree on them exactly. */
export function runtimeArguments(
  stateDirectory: string,
  workspace: string,
  toolHeartbeatMs: number,
  fixtureProvider = false,
  access?: ToolAccess,
): string[] {
  const commands = access?.commands.filter((path) => existsSync(path)) ?? [];
  return [
    "--state-directory",
    stateDirectory,
    "--workspace",
    workspace,
    "--tool-heartbeat-ms",
    String(toolHeartbeatMs),
    ...(fixtureProvider ? ["--fixture-provider"] : []),
    ...(access === undefined || access.files === "" ? [] : ["--allow-files", access.files]),
    ...(access === undefined || access.fileWrites === ""
      ? []
      : ["--allow-file-writes", access.fileWrites]),
    ...commands.flatMap((path) => ["--allow-command", path]),
    ...(access === undefined || commands.length === 0
      ? []
      : ["--command-approval", access.commandApproval]),
  ];
}
