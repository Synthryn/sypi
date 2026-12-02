import type { Arguments } from "../runtime/launch-args.ts";

export const HEADLESS_USAGE =
  "usage: sypi -p [<prompt>] [--model <id>] [--profile <name>] [--continue <sessionId|last>] [--allow <tool>]... [--json] [--color]\n" +
  "       sypi --mode ndjson [--model <id>] [--profile <name>] [--continue <sessionId|last>] [--allow <tool>]...\n" +
  "       (both also take --state-directory <dir> --workspace <dir> --config <file.toml>)";

export interface HeadlessOptions {
  readonly mode: "print" | "ndjson";
  /** The `-p` argument; the piped stdin follows it. */
  readonly prompt: string;
  readonly json: boolean;
  readonly color: boolean;
  readonly model: string | undefined;
  readonly profile: string | undefined;
  readonly continue: string | undefined;
  /** Tools whose approvals are allowed once, for this run only. */
  readonly allow: readonly string[];
  /** The runtime arguments the TUI shares. */
  readonly runtime: Arguments;
}

const VALUE_FLAGS = [
  "--model",
  "--profile",
  "--continue",
  "--allow",
  "--mode",
  "--state-directory",
  "--workspace",
  "--config",
  "--fixture-scenario",
];
const SWITCHES = ["--json", "--color", "--fixture-provider"];

/** Whether the command line asks for a headless run (and so must not load the TUI). */
export const isHeadless = (argv: readonly string[]): boolean =>
  argv.includes("-p") || argv.includes("--print") || argv.includes("--mode");

/** Throws the usage text (or a specific reason) for a malformed command line. */
export function parseHeadless(argv: readonly string[]): HeadlessOptions {
  const found = new Map<string, string>();
  const allow: string[] = [];
  const switches = new Set<string>();
  let print: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index] ?? "";
    if (flag === "-p" || flag === "--print") {
      if (print !== undefined) throw new Error(HEADLESS_USAGE);
      const next = argv[index + 1];
      // A dash-led word is a flag (known or not), never the prompt: an unknown one then prints the usage.
      const takes = next !== undefined && !next.startsWith("-");
      print = takes ? next : "";
      if (takes) index += 1;
    } else if (SWITCHES.includes(flag)) {
      switches.add(flag);
    } else if (VALUE_FLAGS.includes(flag)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(HEADLESS_USAGE);
      index += 1;
      if (flag === "--allow") allow.push(value);
      else if (found.has(flag)) throw new Error(HEADLESS_USAGE);
      else found.set(flag, value);
    } else throw new Error(HEADLESS_USAGE);
  }
  const mode = found.get("--mode");
  if (mode !== undefined && mode !== "ndjson")
    throw new Error(`unknown mode "${mode}"; expected ndjson`);
  if (mode !== undefined && print !== undefined)
    throw new Error("-p and --mode cannot be combined");
  if (found.has("--profile") && found.has("--continue")) {
    throw new Error("--profile and --continue cannot be combined: a session keeps its own profile");
  }
  const scenario = found.get("--fixture-scenario");
  if (scenario !== undefined && !switches.has("--fixture-provider"))
    throw new Error(HEADLESS_USAGE);
  if (mode !== undefined && (switches.has("--json") || switches.has("--color"))) {
    throw new Error("--json and --color apply to -p only");
  }
  return {
    mode: mode === undefined ? "print" : "ndjson",
    prompt: print ?? "",
    json: switches.has("--json"),
    color: switches.has("--color"),
    model: found.get("--model"),
    profile: found.get("--profile"),
    continue: found.get("--continue"),
    allow,
    runtime: {
      stateDirectory: found.get("--state-directory"),
      workspace: found.get("--workspace"),
      config: found.get("--config"),
      theme: undefined,
      fixture: undefined,
      fixtureApproval: undefined,
      fixtureProvider: switches.has("--fixture-provider"),
      fixtureScenario: scenario as Arguments["fixtureScenario"],
    },
  };
}
