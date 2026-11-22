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

/** The runtime's own arguments: the early launch and the normal attach must agree on them exactly. */
export function runtimeArguments(
  stateDirectory: string,
  workspace: string,
  toolHeartbeatMs: number,
  fixtureProvider = false,
): string[] {
  return [
    "--state-directory",
    stateDirectory,
    "--workspace",
    workspace,
    "--tool-heartbeat-ms",
    String(toolHeartbeatMs),
    ...(fixtureProvider ? ["--fixture-provider"] : []),
  ];
}
