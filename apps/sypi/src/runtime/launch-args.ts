import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { allOf, has, parse, textOf } from "../cli/parse.ts";
import { UsageError } from "../cli/usage.ts";
import { requireFolder } from "../config/trust.ts";
import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";
import { stateInsideWorkspace } from "../../../../packages/runtime/src/storage/private-files.ts";

export interface Arguments {
  readonly stateDirectory: string | undefined;
  readonly workspace: string | undefined;
  /** `--connect`: the state directory holds someone else's runtime, to be attached to and left alone. */
  readonly connectOnly?: boolean;
  readonly config: string | undefined;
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
  /** US dollars the session may spend before its runs are stopped. */
  readonly maxCost?: number;
  /** Directories `--add-dir` adds to the workspace, resolved against the launch directory. */
  readonly addDirs: readonly string[];
  /** The session `--fork` starts a new session from. */
  readonly fork: string | undefined;
  /** SDK plugin folders `--plugin-dir` names: reviewed, installed for this run and removed after. */
  readonly pluginFolders: readonly string[];
  /** Settings for this run only, in the order given: `--set` and the flags that alias a setting. */
  readonly overrides: readonly { readonly id: string; readonly raw: string }[];
  /** The words after the flags: the first message of the session. */
  readonly prompt: string | undefined;
}

/** The session the command line names, which the window opens in. */
export const namedSession = (args: Pick<LaunchArguments, "resume" | "fork">): string | undefined =>
  args.fork ?? (args.resume?.kind === "id" ? args.resume.id : undefined);

/** The setting a flag overrides for one run; undefined for a flag that overrides none. */
export function settingOverride(
  spec: { readonly flag: string; readonly setting?: string },
  value: string | boolean,
  directory?: string,
): { id: string; raw: string } | undefined {
  if (spec.flag === "--set") {
    const at = typeof value === "string" ? value.indexOf("=") : -1;
    if (typeof value !== "string" || at < 1) throw new UsageError("--set takes key=value");
    return { id: value.slice(0, at), raw: value.slice(at + 1) };
  }
  if (spec.flag === "--system-prompt")
    return { id: "context.basePrompt", raw: basePromptOf(String(value), directory) };
  return spec.setting === undefined ? undefined : { id: spec.setting, raw: String(value) };
}

/** `--system-prompt`'s value as `context.basePrompt` reads it: the file's path when one exists, else the text itself. */
export function basePromptOf(value: string, directory: string = process.cwd()): string {
  const path = resolve(directory, value);
  return value.trim() !== "" && existsSync(path) ? path : `text:${value}`;
}

/** Throws a `UsageError` naming the first thing wrong with the command line. */
export function parseArguments(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): LaunchArguments {
  const parsed = parse(args);
  if (parsed.mode !== undefined) {
    throw new UsageError(`${parsed.mode.spec.flag} is a mode and starts no session`);
  }
  const overrides: { id: string; raw: string }[] = [];
  const bundleFolders: string[] = [];
  const pluginFolders: string[] = [];
  for (const { spec, value } of parsed.given) {
    if (spec.headless === true) {
      throw new UsageError(`${spec.flag} belongs to a headless run: add --print or --mode`);
    }
    if (spec.flag === "--plugin-dir") {
      const folder = resolve(String(value));
      // A folder with a plugin manifest is an SDK plugin; any other is a plugin bundle.
      if (existsSync(join(folder, "sypi-plugin.json"))) pluginFolders.push(folder);
      else bundleFolders.push(folder);
    } else {
      const override = settingOverride(spec, value);
      if (override !== undefined) overrides.push(override);
    }
  }
  if (pluginFolders.length + bundleFolders.length > 0 && has(parsed, "--connect"))
    throw new UsageError(
      "--plugin-dir cannot be combined with --connect: what is in the folder would be added to the other runtime",
    );
  // shortcut: replaces the saved folder list for this run, so --plugin-dir shows only these; merge when asked.
  if (bundleFolders.length > 0)
    overrides.push({
      id: "pluginBundles.directories",
      raw: JSON.stringify(bundleFolders),
    });
  const fixtureProvider = has(parsed, "--fixture-provider");
  const scenario = textOf(parsed, "--fixture-scenario");
  if (scenario !== undefined && !fixtureProvider) {
    throw new UsageError("--fixture-scenario needs --fixture-provider");
  }
  if (has(parsed, "--continue") && has(parsed, "--resume")) {
    throw new UsageError("--continue and --resume cannot be combined");
  }
  if (has(parsed, "--fork") && (has(parsed, "--continue") || has(parsed, "--resume"))) {
    throw new UsageError("--fork cannot be combined with --continue or --resume");
  }
  if (
    has(parsed, "--profile") &&
    (has(parsed, "--continue") || has(parsed, "--resume") || has(parsed, "--fork"))
  ) {
    throw new UsageError(
      "--profile cannot be combined with --continue or --resume: a session keeps its own profile",
    );
  }
  const cost = textOf(parsed, "--max-cost");
  const maxCost = cost === undefined ? undefined : Number(cost);
  if (maxCost !== undefined && !(maxCost > 0 && Number.isFinite(maxCost)))
    throw new UsageError("--max-cost takes a positive number");
  const id = textOf(parsed, "--continue") ?? textOf(parsed, "--resume");
  const resume: ResumeRequest | undefined = has(parsed, "--continue")
    ? id === undefined || id === "last"
      ? { kind: "last" }
      : { kind: "id", id }
    : has(parsed, "--resume")
      ? id === undefined
        ? { kind: "pick" }
        : { kind: "id", id }
      : undefined;
  return {
    stateDirectory: textOf(parsed, "--connect") ?? textOf(parsed, "--state-directory"),
    ...(textOf(parsed, "--connect") === undefined ? {} : { connectOnly: true }),
    workspace: textOf(parsed, "--workspace"),
    config: textOf(parsed, "--config-file"),
    fixture: textOf(parsed, "--fixture"),
    fixtureApproval: textOf(parsed, "--fixture-approval"),
    fixtureProvider,
    fixtureScenario: scenario as Arguments["fixtureScenario"],
    // SYPI_PROFILE is the flag's fallback; it never conflicts with a resumed or forked session, which keeps its own profile.
    profile:
      textOf(parsed, "--profile") ??
      (resume === undefined && !has(parsed, "--fork")
        ? env["SYPI_PROFILE"] || undefined
        : undefined),
    resume,
    addDirs: allOf(parsed, "--add-dir"),
    fork: textOf(parsed, "--fork"),
    ...(maxCost === undefined ? {} : { maxCost }),
    model: textOf(parsed, "--model"),
    effort: textOf(parsed, "--effort"),
    overrides,
    pluginFolders,
    prompt: parsed.prompt,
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
  // Windows has no `/bin/sh`: the runtime reads the name as Git for Windows' bash.
  const commands =
    access?.commands.filter(
      (path) =>
        (process.platform === "win32" && path === "/bin/sh") ||
        (isAbsolute(path) && existsSync(path)),
    ) ?? [];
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

/** Refuses a folder that holds the runtime's own state, such as the home folder. */
export function requireApart(stateDirectory: string, workspace: string): void {
  requireFolder(workspace);
  const refusal = stateInsideWorkspace(stateDirectory, workspace);
  if (refusal !== undefined) throw new LastingFailure(refusal);
}

/** The flags that lead back to the runtime this run uses; none for the one in the SyPi home. */
export const runtimeFlags = (
  args: Pick<Arguments, "stateDirectory" | "connectOnly">,
): readonly string[] =>
  args.stateDirectory === undefined
    ? []
    : [args.connectOnly ? "--connect" : "--state-directory", resolve(args.stateDirectory)];

/** The folder this launch works in, as its physical path. */
export function resolveWorkspace(
  args: Pick<Arguments, "workspace">,
  env: NodeJS.ProcessEnv,
): string {
  const workspace = realPath(args.workspace ?? env["INIT_CWD"] ?? process.cwd());
  if (!statSync(workspace).isDirectory()) throw new Error(`${workspace} is not a directory`);
  return workspace;
}
