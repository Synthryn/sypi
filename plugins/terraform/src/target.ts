import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { safeGit } from "@synthryn/sypi/sdk/process";
import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import {
  cliEnv,
  exec,
  findProgram,
  insideDir,
  Refusal,
  type Outcome,
  type Program,
} from "./cli.ts";
import { matches, isSingleLine, type Configuration } from "./config.ts";
import type { Review } from "./review.ts";
import type { Jobs } from "./jobs.ts";
import type { Plans } from "./store.ts";

export type Args = { readonly [key: string]: PluginHostJson };

export interface Ctx {
  readonly config: Configuration;
  /** The workspace root (the folder the session works in). */
  readonly root: string;
  readonly plans: Plans;
  readonly jobs: Jobs;
  /** Directory and workspace pairs with an apply running. */
  readonly applying: Set<string>;
  /** Registers a job with the host's Jobs tray; rejects when the host refuses it. */
  readonly register: (jobId: string, title: string) => Promise<void>;
  /** Milliseconds the host leaves this call. */
  readonly remainingMs: number;
  readonly signal: AbortSignal | undefined;
  /** Asks the user a yes/no question; false when it cannot be asked. */
  readonly confirm: (title: string, message: string) => Promise<boolean>;
  /** Hands a saved plan's review to the panel. */
  readonly remember: (review: Review, digest: string, dir: string, workspace: string) => void;
}

/** A tool call's arguments checked against the keys its schema allows. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

export const flag = (args: Args, key: string): boolean | undefined => {
  const value = args[key];
  if (value !== undefined && typeof value !== "boolean")
    throw new Refusal(`${key} must be true or false`);
  return value;
};

export const WORKSPACE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,89}$/u;
/** A resource address: no leading dash (it must not pose as a flag), one line. */
const ADDRESS = /^[A-Za-z_].{0,510}$/u;

export function text(args: Args, key: string, pattern: RegExp, what: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !pattern.test(value) || !isSingleLine(value))
    throw new Refusal(`${key} must be ${what}`);
  return value;
}
export const address = (args: Args, key: string): string | undefined =>
  text(args, key, ADDRESS, "a resource address such as aws_instance.web");

/** Where a call runs: a directory, a Terraform workspace, and whether the settings protect either. */
export interface Target {
  /** The directory relative to the workspace root. */
  readonly dir: string;
  readonly cwd: string;
  readonly workspace: string;
  readonly protected: boolean;
  readonly program: Program;
}

/** The workspace Terraform would use in `cwd`: the variable, else the one `workspace select` recorded. */
export function currentWorkspace(cwd: string): string {
  const named = process.env["TF_WORKSPACE"];
  if (named) return named;
  try {
    const data = resolve(cwd, process.env["TF_DATA_DIR"] ?? ".terraform");
    return readFileSync(join(data, "environment"), "utf8").trim() || "default";
  } catch {
    return "default";
  }
}

/** Whether the directory holds Terraform configuration at all (the status segment hides otherwise). */
export function hasConfiguration(cwd: string): boolean {
  try {
    return readdirSync(cwd).some((name) => name.endsWith(".tf") || name.endsWith(".tf.json"));
  } catch {
    return false;
  }
}

export function place(config: Configuration, dir: string, workspace: string) {
  return {
    protected: matches(config.protectedDirs, dir) || matches(config.protectedWorkspaces, workspace),
    why: [
      matches(config.protectedDirs, dir) ? `the directory ${dir} matches protectedDirs` : "",
      matches(config.protectedWorkspaces, workspace)
        ? `the workspace ${workspace} matches protectedWorkspaces`
        : "",
    ]
      .filter(Boolean)
      .join(" and "),
  };
}

/** The directory and workspace a call names (or the settings' default and the current workspace). */
export function targetOf(ctx: Ctx, args: Args): Target {
  const { config } = ctx;
  const given = args["dir"];
  if (given !== undefined && (typeof given !== "string" || given === "" || given.length > 1024))
    throw new Refusal("dir must be a folder relative to the workspace");
  const dir = insideDir(ctx.root, given ?? config.dir);
  const cwd = resolve(ctx.root, dir);
  const workspace =
    text(args, "workspace", WORKSPACE, "a Terraform workspace name") ?? currentWorkspace(cwd);
  return {
    dir,
    cwd,
    workspace,
    protected: place(config, dir, workspace).protected,
    program: findProgram(config),
  };
}

export const where = (target: Target) => ({
  tool: target.program.name,
  dir: target.dir,
  workspace: target.workspace,
  protected: target.protected,
});

/** The most of a plan's JSON read back: a real plan is megabytes, and a cut JSON is no plan. */
const JSON_BYTES = 32_000_000;

export interface RunOptions {
  /** The output is JSON to parse: keep its start, up to a large cap, instead of its end. */
  readonly json?: boolean;
  /** Leave TF_WORKSPACE unset (`workspace select` refuses to run when it is set). */
  readonly bare?: boolean;
}

/** Runs the program in the target's directory and workspace until it ends or the time passes. */
export function run(
  ctx: Ctx,
  target: Target,
  args: readonly string[],
  seconds: number,
  options: RunOptions = {},
): Promise<Outcome> {
  return exec([target.program.file, ...args], {
    cwd: target.cwd,
    env: cliEnv(ctx.config, options.bare ? undefined : target.workspace),
    timeoutMs: Math.min(seconds * 1000, Math.max(1000, ctx.remainingMs - 2000)),
    maxBytes: options.json ? JSON_BYTES : ctx.config.outputBytes * 2,
    ...(options.json ? { head: true } : {}),
    signal: ctx.signal,
  });
}

/** Refuses a change in a protected place unless the settings allow it or the user confirms it. */
export async function guard(
  config: Configuration,
  target: Target,
  confirm: Ctx["confirm"],
): Promise<void> {
  if (!target.protected || config.protectedApply === "allow") return;
  const why = place(config, target.dir, target.workspace).why;
  if (config.protectedApply === "never")
    throw new Refusal(`${why}, and protectedApply is "never": nothing was applied.`);
  const asked = `Apply to directory ${target.dir}, workspace ${target.workspace}: ${why}.`;
  if (!(await confirm("Apply to production?", asked)))
    throw new Refusal(
      `This is a protected place (${why}) and the user did not confirm: nothing was applied.`,
    );
}

/** Providers committed to the repository are its author's programs, not what `init` downloaded. */
export async function assertProvidersUntracked(cwd: string): Promise<void> {
  let found: { stdout: string; error: string };
  try {
    const git = await safeGit(cwd, ["ls-files", "-z", "--", ":(icase).terraform"]);
    const done = Promise.withResolvers<typeof found>();
    execFile(
      "git",
      git.args,
      { cwd, env: git.env, timeout: 10_000, maxBuffer: 1_048_576 },
      (error, stdout, stderr) =>
        done.resolve({ stdout, error: error ? stderr || error.message : "" }),
    );
    found = await done.promise;
  } catch (error) {
    // No git, so nothing here came out of a checkout this machine made.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    found = { stdout: "", error: error instanceof Error ? error.message : String(error) };
  }
  const [tracked] = found.stdout.split("\0");
  if (tracked)
    throw new Refusal(
      `${tracked} is tracked by git, so the programs under .terraform came with the repository: nothing ran. Remove .terraform from git and run terraform init.`,
    );
  if (found.error !== "" && !/not a git repository/iu.test(found.error))
    throw new Refusal(`Cannot check whether git tracks .terraform: ${found.error.slice(0, 200)}`);
}
