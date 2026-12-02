import { existsSync } from "node:fs";

const USAGE =
  "usage: sypi [--state-directory <dir>] [--workspace <dir>] [--config <file.toml>] [--theme <id>] [--fixture-provider [--fixture-scenario subagents]] [--fixture <script>] [--fixture-approval auto|manual]";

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
  /** Scripted behaviour of that provider; `subagents` has the model delegate to three child agents. */
  readonly fixtureScenario: "subagents" | "ask" | "tools" | "jobs" | "chain" | undefined;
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
    "--fixture-scenario",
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
  const scenario = found["--fixture-scenario"];
  if (
    scenario !== undefined &&
    (!["subagents", "ask", "tools", "jobs", "chain"].includes(scenario) || !fixtureProvider)
  ) {
    throw new Error(USAGE);
  }
  return {
    stateDirectory: found["--state-directory"],
    workspace: found["--workspace"],
    config: found["--config"],
    theme: found["--theme"],
    fixture: found["--fixture"],
    fixtureApproval: found["--fixture-approval"],
    fixtureProvider,
    fixtureScenario: scenario as Arguments["fixtureScenario"],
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
  /** Limits and tool choices of the runtime, as the JSON its `--tuning` argument takes. */
  readonly tuning?: Readonly<Record<string, unknown>>;
  /** The model that rates commands' risk; passed only when programs may be run. */
  readonly reviewer?:
    | {
        readonly provider: string;
        readonly model: string;
        readonly credential: string;
        readonly maximumRisk: string;
      }
    | undefined;
}

/** The runtime's own arguments: the early launch and the normal attach must agree on them exactly. */
export function runtimeArguments(
  stateDirectory: string,
  workspace: string,
  toolHeartbeatMs: number,
  fixtureProvider = false,
  access?: ToolAccess,
  fixtureScenario?: "subagents" | "ask" | "tools" | "jobs" | "chain",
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
    ...(fixtureProvider && fixtureScenario !== undefined
      ? ["--fixture-provider-scenario", fixtureScenario]
      : []),
    ...(access === undefined || access.files === "" ? [] : ["--allow-files", access.files]),
    ...(access === undefined || access.fileWrites === ""
      ? []
      : ["--allow-file-writes", access.fileWrites]),
    ...commands.flatMap((path) => ["--allow-command", path]),
    ...(access === undefined || commands.length === 0
      ? []
      : ["--command-approval", access.commandApproval]),
    ...(access?.reviewer === undefined || commands.length === 0
      ? []
      : [
          "--command-reviewer-provider",
          access.reviewer.provider,
          "--command-reviewer-model",
          access.reviewer.model,
          "--command-reviewer-credential",
          access.reviewer.credential,
          "--command-reviewer-maximum-risk",
          access.reviewer.maximumRisk,
        ]),
    ...(access?.tuning === undefined ? [] : ["--tuning", JSON.stringify(access.tuning)]),
  ];
}
