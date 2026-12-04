import { existsSync } from "node:fs";
import { FLAGS } from "../cli/table.ts";
import { UsageError } from "../cli/usage.ts";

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

/** What `--continue` and `--resume` ask for at launch. */
export type ResumeRequest =
  | { readonly kind: "last" }
  | { readonly kind: "id"; readonly id: string }
  | { readonly kind: "pick" };

/** The terminal client's command line: the runtime's arguments plus what applies to this run only. */
export interface LaunchArguments extends Arguments {
  /** A runtime profile a new session starts under. */
  readonly profile: string | undefined;
  readonly resume: ResumeRequest | undefined;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  /** Settings for this run only, in the order given: `--set` and the flags that alias a setting. */
  readonly overrides: readonly { readonly id: string; readonly raw: string }[];
  /** The words after the options, joined with single spaces: the first message of the run. */
  readonly prompt: string | undefined;
}

/** Throws a `UsageError` naming the first thing wrong with the command line. */
export function parseArguments(args: readonly string[]): LaunchArguments {
  const found = new Map<string, string | true>();
  const overrides: { id: string; raw: string }[] = [];
  for (let index = 0; index < args.length; index++) {
    let token = args[index] ?? "";
    let inline: string | undefined;
    const equals = token.startsWith("--") ? token.indexOf("=") : -1;
    if (equals > 0) {
      inline = token.slice(equals + 1);
      token = token.slice(0, equals);
    }
    const spec = FLAGS.find((entry) => entry.flag === token || entry.short === token);
    if (spec === undefined) {
      throw new UsageError(
        token.startsWith("-") ? `unknown option "${token}"` : `unknown command "${token}"`,
      );
    }
    if (spec.headless === true) {
      throw new UsageError(`${spec.flag} belongs to a headless run: add -p or --mode`);
    }
    let value: string | true = true;
    if (spec.value === undefined) {
      if (inline !== undefined) throw new UsageError(`${spec.flag} takes no value`);
    } else if (inline !== undefined) value = inline;
    else {
      const next = args[index + 1];
      if (spec.optional === true) {
        if (next !== undefined && !next.startsWith("-")) value = args[++index] ?? "";
      } else if (next === undefined || next.startsWith("--")) {
        throw new UsageError(`${spec.flag} needs a value: ${spec.flag} <${spec.value}>`);
      } else value = args[++index] ?? "";
    }
    if (typeof value === "string" && spec.choices !== undefined && !spec.choices.includes(value)) {
      throw new UsageError(`${spec.flag} takes ${spec.choices.join(", ")}, not "${value}"`);
    }
    if (spec.flag === "--set") {
      const at = typeof value === "string" ? value.indexOf("=") : -1;
      if (typeof value !== "string" || at < 1) throw new UsageError("--set takes key=value");
      overrides.push({ id: value.slice(0, at), raw: value.slice(at + 1) });
      continue;
    }
    if (spec.repeatable !== true && found.has(spec.flag)) {
      throw new UsageError(`${spec.flag} was given twice`);
    }
    found.set(spec.flag, value);
    if (spec.setting !== undefined) {
      overrides.push({ id: spec.setting, raw: value === true ? "true" : value });
    }
  }
  const text = (flag: string): string | undefined => {
    const value = found.get(flag);
    return typeof value === "string" ? value : undefined;
  };
  const fixtureProvider = found.has("--fixture-provider");
  const scenario = text("--fixture-scenario");
  if (scenario !== undefined && !fixtureProvider) {
    throw new UsageError("--fixture-scenario needs --fixture-provider");
  }
  if (found.has("--continue") && found.has("--resume")) {
    throw new UsageError("--continue and --resume cannot be combined");
  }
  if (found.has("--profile") && (found.has("--continue") || found.has("--resume"))) {
    throw new UsageError(
      "--profile cannot be combined with --continue or --resume: a session keeps its own profile",
    );
  }
  const id = text("--continue") ?? text("--resume");
  const resume: ResumeRequest | undefined = found.has("--continue")
    ? id === undefined || id === "last"
      ? { kind: "last" }
      : { kind: "id", id }
    : found.has("--resume")
      ? id === undefined
        ? { kind: "pick" }
        : { kind: "id", id }
      : undefined;
  return {
    stateDirectory: text("--state-directory"),
    workspace: text("--workspace"),
    config: text("--config"),
    theme: text("--theme"),
    fixture: text("--fixture"),
    fixtureApproval: text("--fixture-approval"),
    fixtureProvider,
    fixtureScenario: scenario as Arguments["fixtureScenario"],
    profile: text("--profile"),
    resume,
    model: text("--model"),
    effort: text("--effort"),
    overrides,
    prompt: undefined,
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
