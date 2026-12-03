import type { Arguments } from "../runtime/launch-args.ts";

/** Every flag a headless run takes: the parser's flag sets and the usage text come from this table. */
export const HEADLESS_FLAGS: readonly { flag: string; value?: string; summary: string }[] = [
  { flag: "--model", value: "id", summary: "the model to use" },
  { flag: "--profile", value: "name", summary: "the profile to run under" },
  { flag: "--continue", value: "sessionId|last", summary: "add to an earlier session" },
  { flag: "--allow", value: "tool", summary: "allow this tool's approvals once; repeatable" },
  {
    flag: "--mode",
    value: "print|ndjson",
    summary: "ndjson: the machine protocol on stdin/stdout",
  },
  { flag: "--json", summary: "-p: print one JSON object instead of the text" },
  { flag: "--color", summary: "-p: colour the error line" },
  { flag: "--max-time", value: "seconds", summary: "stop a run that lasts longer" },
  { flag: "--max-cost", value: "usd", summary: "stop once the session has spent this much" },
  { flag: "--warn-cost", value: "usd", summary: "warn once when the session has spent this much" },
  { flag: "--print-thoughts", summary: "show the model's reasoning (stderr, or thinking events)" },
  { flag: "--wait-async", summary: "stay until background jobs and the runs they start are over" },
  { flag: "--state-directory", value: "dir", summary: "the runtime's state directory" },
  { flag: "--workspace", value: "dir", summary: "the workspace directory" },
  { flag: "--config", value: "file.toml", summary: "the settings file" },
  { flag: "--fixture-provider", summary: "use the offline fixture provider" },
  { flag: "--fixture-scenario", value: "name", summary: "the fixture provider's scenario" },
];

export const HEADLESS_USAGE =
  "usage: sypi -p [<prompt>] [options]\n" +
  "       sypi --mode ndjson [options]\n" +
  "options:\n" +
  HEADLESS_FLAGS.map(
    ({ flag, value, summary }) =>
      `  ${(value === undefined ? flag : `${flag} <${value}>`).padEnd(34)}${summary}`,
  ).join("\n");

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
  /** Seconds one run may last before it is stopped. */
  readonly maxTime: number | undefined;
  /** US dollars the session may spend after the run starts before it is stopped. */
  readonly maxCost: number | undefined;
  /** US dollars after which a warning is given once. */
  readonly warnCost: number | undefined;
  /** Show the model's reasoning (stderr in `-p`, `thinking` events in ndjson). */
  readonly printThoughts: boolean;
  /** Stay until background jobs have finished and the runs their results start are over. */
  readonly waitAsync: boolean;
  /** The runtime arguments the TUI shares. */
  readonly runtime: Arguments;
}

const VALUE_FLAGS = HEADLESS_FLAGS.filter((entry) => entry.value !== undefined).map(
  (entry) => entry.flag,
);
const SWITCHES = HEADLESS_FLAGS.filter((entry) => entry.value === undefined).map(
  (entry) => entry.flag,
);
const LIMIT_FLAGS = ["--max-time", "--max-cost", "--warn-cost"];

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
  const limits = new Map<string, number>();
  for (const flag of LIMIT_FLAGS) {
    const raw = found.get(flag);
    if (raw === undefined) continue;
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(value) || value <= 0)
      throw new Error(`${flag} takes a positive number`);
    limits.set(flag, value);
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
    maxTime: limits.get("--max-time"),
    maxCost: limits.get("--max-cost"),
    warnCost: limits.get("--warn-cost"),
    printThoughts: switches.has("--print-thoughts"),
    waitAsync: switches.has("--wait-async"),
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
