import { allOf, has, parse, textOf, valueOf } from "../cli/parse.ts";
import { UsageError } from "../cli/usage.ts";
import { settingOverride, type Arguments } from "../runtime/launch-args.ts";
import { loadOutputSchema, type OutputSchema } from "./output-schema.ts";

export interface HeadlessOptions {
  readonly mode: "print" | "ndjson" | "linear";
  /** The prompt words; the piped stdin follows them. */
  readonly prompt: string;
  readonly json: boolean;
  readonly color: boolean;
  readonly model: string | undefined;
  /** Reasoning effort for the session's model (or `--model`); refused when the model has no such level. */
  readonly effort: string | undefined;
  readonly profile: string | undefined;
  readonly continue: string | undefined;
  /** The session `--fork` starts a new one from. */
  readonly fork: string | undefined;
  /** Directories `--add-dir` adds to the workspace, as typed; `launchDirectory` resolves relative ones. */
  readonly addDirs: readonly string[];
  readonly launchDirectory: string;
  /** Tools whose approvals are allowed once, for this run only. */
  readonly allow: readonly string[];
  /** Seconds one run may last before it is stopped. */
  readonly maxTime: number | undefined;
  /** US dollars the session may spend after the run starts before it is stopped. */
  readonly maxCost: number | undefined;
  /** US dollars after which a warning is given once. */
  readonly warnCost: number | undefined;
  /** `--output-schema`: the JSON Schema the final answer of a `--print` run must match. */
  readonly outputSchema: OutputSchema | undefined;
  /** `--set`, `--private`, `--tools` and the like: settings for this run only, unchecked. */
  readonly overrides: readonly { readonly id: string; readonly raw: string }[];
  /** `--stream`: `--print` writes each event as a JSON line, then the result. */
  readonly stream: boolean;
  /** `--fail-on-error`: ndjson exits 1 when the last run it was asked for failed. */
  readonly failOnError: boolean;
  /** Show the model's reasoning (stderr in `--print`, `thinking` events in ndjson). */
  readonly printThoughts: boolean;
  /** Stay until background jobs have finished and the runs their results start are over. */
  readonly waitAsync: boolean;
  /** The runtime arguments the TUI shares. */
  readonly runtime: Arguments;
}

const APPROVAL_NAMES = new Set(["read", "edit", "create", "replace", "write", "file", "command"]);

/** What to say about `--allow` names that are no approval of SyPi's own; such a name can still be an MCP server's tool. */
export const unknownAllowed = (allow: readonly string[]): string[] =>
  allow.flatMap((name) => {
    // Plugin tools were once written "<plugin>: <tool>"; a script that still says so would stop unexplained.
    const former = /^([^\s:]+): (\S+)$/u.exec(name);
    if (former !== null)
      return [
        `--allow "${name}": a plugin's tool is written "${former[1]}.${former[2]}"; this spelling does not answer it`,
      ];
    return APPROVAL_NAMES.has(name) || /[.:]/u.test(name)
      ? []
      : [
          `--allow ${name}: not an approval SyPi knows (read, edit, create, replace, write, command, or "<plugin>.<tool>"); it answers only an MCP tool of that name`,
        ];
  });

/** Whether `--allow` answers this approval; a new file is approved as `create`, which people call writing. */
export const allows = (allow: readonly string[], tool: string): boolean =>
  allow.includes(tool) || (tool === "create" && allow.includes("write"));

const LIMIT_FLAGS = ["--max-time", "--max-cost", "--warn-cost"];

/** The TUI's flags that override a setting and mean the same without it. */
const OVERRIDE_FLAGS = [
  "--system-prompt",
  "--set",
  "--private",
  "--tools",
  "--append-instructions",
];

/** The flags beside the headless ones that mean something without the UI. */
const SHARED = new Set([
  "--print",
  "--screen-reader",
  "--mode",
  "--max-cost",
  "--model",
  "--effort",
  "--profile",
  "--continue",
  "--fork",
  "--add-dir",
  ...OVERRIDE_FLAGS,
  "--state-directory",
  "--connect",
  "--workspace",
  "--config-file",
  "--fixture-provider",
  "--fixture-scenario",
]);

/** Whether the command line asks for a headless run (and so must not load the TUI). */
export function isHeadless(argv: readonly string[]): boolean {
  try {
    const parsed = parse(argv);
    return (
      parsed.mode === undefined &&
      ["--print", "--screen-reader", "--mode"].some((flag) => has(parsed, flag))
    );
  } catch {
    return false;
  }
}

/** Throws a `UsageError` for a malformed command line. */
export function parseHeadless(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): HeadlessOptions {
  const parsed = parse(argv);
  if (parsed.mode !== undefined) {
    throw new UsageError(`${parsed.mode.spec.flag} cannot be combined with --print or --mode`);
  }
  for (const { spec } of parsed.given) {
    if (spec.headless !== true && !SHARED.has(spec.flag)) {
      throw new UsageError(`${spec.flag} does not apply to a headless run`);
    }
  }
  const print = has(parsed, "--print");
  const mode = textOf(parsed, "--mode");
  if (mode !== undefined && print) throw new UsageError("--print and --mode cannot be combined");
  const prompt = parsed.prompt ?? "";
  const linear = has(parsed, "--screen-reader");
  if (linear) {
    const clash = [
      "--print",
      "--mode",
      "--json",
      "--stream",
      "--color",
      "--output-schema",
      "--print-thoughts",
      "--wait-async",
      "--fail-on-error",
      ...LIMIT_FLAGS,
    ].find((flag) => has(parsed, flag));
    if (clash !== undefined)
      throw new UsageError(`--screen-reader cannot be combined with ${clash}`);
  }
  if (mode !== undefined && prompt !== "") {
    throw new UsageError("--mode ndjson reads its input from stdin and takes no prompt words");
  }
  const schemaFlag = textOf(parsed, "--output-schema");
  if (schemaFlag !== undefined && mode !== undefined) {
    throw new UsageError("--output-schema applies to --print only");
  }
  const launchDirectory = textOf(parsed, "--workspace") ?? env["INIT_CWD"] ?? process.cwd();
  const overrides = parsed.given.flatMap(({ spec, value }) =>
    OVERRIDE_FLAGS.includes(spec.flag) ? (settingOverride(spec, value, launchDirectory) ?? []) : [],
  );
  if (
    mode !== undefined &&
    (has(parsed, "--json") || has(parsed, "--color") || has(parsed, "--stream"))
  ) {
    throw new UsageError("--json, --stream and --color apply to --print only");
  }
  if (mode === undefined && has(parsed, "--fail-on-error")) {
    throw new UsageError("--fail-on-error applies to --mode ndjson only");
  }
  const continued = valueOf(parsed, "--continue");
  if (has(parsed, "--profile") && continued !== undefined) {
    throw new UsageError(
      "--profile and --continue cannot be combined: a session keeps its own profile",
    );
  }
  const fork = textOf(parsed, "--fork");
  if (fork !== undefined && (continued !== undefined || has(parsed, "--profile"))) {
    throw new UsageError(
      "--fork cannot be combined with --continue or --profile: a forked session keeps its own profile",
    );
  }
  const limits = new Map<string, number>();
  for (const flag of LIMIT_FLAGS) {
    const raw = textOf(parsed, flag);
    if (raw === undefined) continue;
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(value) || value <= 0)
      throw new UsageError(`${flag} takes a positive number`);
    limits.set(flag, value);
  }
  const scenario = textOf(parsed, "--fixture-scenario");
  if (scenario !== undefined && !has(parsed, "--fixture-provider")) {
    throw new UsageError("--fixture-scenario needs --fixture-provider");
  }
  const connect = textOf(parsed, "--connect");
  return {
    mode: linear ? "linear" : mode === undefined ? "print" : "ndjson",
    prompt,
    json: has(parsed, "--json") || has(parsed, "--stream"),
    color: has(parsed, "--color"),
    model: textOf(parsed, "--model"),
    effort: textOf(parsed, "--effort"),
    profile:
      textOf(parsed, "--profile") ??
      (continued === undefined && fork === undefined
        ? env["SYPI_PROFILE"] || undefined
        : undefined),
    continue: continued === undefined ? undefined : continued === true ? "last" : String(continued),
    fork,
    addDirs: allOf(parsed, "--add-dir"),
    launchDirectory,
    allow: allOf(parsed, "--allow"),
    maxTime: limits.get("--max-time"),
    maxCost: limits.get("--max-cost"),
    warnCost: limits.get("--warn-cost"),
    outputSchema:
      schemaFlag === undefined ? undefined : loadOutputSchema(schemaFlag, launchDirectory),
    overrides,
    stream: has(parsed, "--stream"),
    failOnError: has(parsed, "--fail-on-error"),
    printThoughts: has(parsed, "--print-thoughts"),
    waitAsync: has(parsed, "--wait-async"),
    runtime: {
      stateDirectory: connect ?? textOf(parsed, "--state-directory"),
      ...(connect === undefined ? {} : { connectOnly: true }),
      workspace: textOf(parsed, "--workspace"),
      config: textOf(parsed, "--config-file"),
      fixture: undefined,
      fixtureApproval: undefined,
      fixtureProvider: has(parsed, "--fixture-provider"),
      fixtureScenario: scenario as Arguments["fixtureScenario"],
    },
  };
}
