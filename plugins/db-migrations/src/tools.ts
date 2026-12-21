import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { Refusal, type Job } from "./jobs.ts";
import { build, type Command, type Scan } from "./scan.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

export const ACTIONS = ["apply", "rollback", "create"] as const;
export type Action = (typeof ACTIONS)[number];

/** A migration name a tool can safely take as one argument: words, digits, `_`, `-`; spaces become `_`. */
export function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/gu, "_");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/u.test(name))
    throw new Refusal(
      "A migration name is 1 to 60 letters, digits, spaces, _ or -, starting with a letter or digit.",
    );
  return name;
}

export interface Request {
  readonly action: Action;
  readonly name: string;
  readonly confirmProduction: boolean;
}

export function parseApply(args: Args): Request {
  const action = args["action"];
  if (typeof action !== "string" || !(ACTIONS as readonly string[]).includes(action))
    throw new Refusal(`action must be one of ${ACTIONS.join(", ")}`);
  const name = args["name"];
  if (name !== undefined && (typeof name !== "string" || name.length > 64 || name.includes("\0")))
    throw new Refusal("Invalid name");
  const confirm = args["confirmProduction"];
  if (confirm !== undefined && typeof confirm !== "boolean")
    throw new Refusal("confirmProduction must be true or false");
  if (action === "create" && (name === undefined || name.trim() === ""))
    throw new Refusal("create needs a name");
  return { action: action as Action, name: name ?? "", confirmProduction: confirm === true };
}

const PROD_HELP =
  "Add confirmProduction (or /migrate <action> --confirm-production) to run it anyway.";

/** The command a request comes to, or a Refusal saying why nothing should run. */
export function plan(scan: Scan, request: Request, config: Configuration, root: string): Command {
  const { kind, det } = scan;
  if (!kind || !det) throw new Refusal(scan.notes[0] ?? "No migration tool found.");
  const pending = scan.migrations.filter((one) => one.state === "pending").length;
  const applied = scan.migrations.filter((one) => one.state === "applied").length;
  let args: string[] | string;
  if (request.action === "create") args = kind.create(det, cleanName(request.name));
  else {
    if (scan.production !== "" && !request.confirmProduction)
      throw new Refusal(
        `Refused: the database looks like production (${scan.production}). ${PROD_HELP}`,
      );
    if (request.action === "apply" && scan.known && pending === 0)
      throw new Refusal("Nothing is pending: every migration is applied.");
    if (request.action === "rollback" && scan.known && applied === 0)
      throw new Refusal("Nothing is applied, so there is nothing to roll back.");
    args = request.action === "apply" ? kind.up(det) : kind.down(det, scan.migrations);
  }
  if (typeof args === "string") throw new Refusal(args);
  return build(kind, det, args, scan.target, config, root);
}

export const COLUMNS = ["migration", "status"];

/** The scan as the table card reads it: one row per migration, in the order they run. */
export function statusResult(scan: Scan, config: Configuration): PluginHostJson {
  const applied = scan.migrations.filter((one) => one.state === "applied").length;
  const pending = scan.migrations.filter((one) => one.state === "pending").length;
  const rows = scan.migrations.map((one) => [one.name.slice(0, 200), one.state]);
  const shown = rows.slice(-config.toolRows);
  return {
    type: "migrations",
    tool: scan.kind?.label ?? "",
    summary: !scan.kind
      ? (scan.notes[0] ?? "No migration tool found.").slice(0, 500)
      : `${scan.kind.label}: ${scan.migrations.length} migrations, ${applied} applied, ${pending} pending${scan.known ? "" : " (the tool did not say which are applied)"}${scan.production === "" ? "" : `. The database looks like production (${scan.production})`}. Apply with migrations.apply.`,
    applied,
    pending,
    columns: COLUMNS,
    rows: shown,
    notes: scan.notes.slice(0, 8).map((note) => note.slice(0, 300)),
    truncated: rows.length > shown.length,
  };
}

/** How long a run took, as people say it: 0.4 s, 12 s, 3 min 5 s. */
export function span(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 120 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** The result card: one job's state and the end of its output. */
export function jobResult(job: Job, now: number): PluginHostJson {
  const duration = Math.min((job.endedAt ?? now) - job.startedAt, 86_400_000);
  const how =
    job.status === "running"
      ? "is still running in the background"
      : job.status === "exited" && job.exitCode === 0
        ? "succeeded"
        : job.status === "exited"
          ? `failed (exit ${job.exitCode})`
          : job.status === "timed_out"
            ? "timed out"
            : job.status === "stopped"
              ? "was stopped"
              : "could not start";
  return {
    job: job.id,
    action: job.action,
    command: job.command.slice(0, 1024),
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    output: job.output,
    truncated: job.truncated,
    timedOut: job.status === "timed_out",
    durationMs: duration,
    refused: false,
    text: `Migration ${job.action} ${how} (${job.command}, ${span(duration)}).${
      job.output.trim() === "" ? "" : `\n\n${job.output.trim().slice(-2000)}`
    }`,
  };
}

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to it only as
 * "denied by policy", so the reason travels in an ordinary result instead.
 */
export function refused(reason: string): PluginHostJson {
  return {
    job: "",
    action: "",
    command: "",
    status: "refused",
    exitCode: null,
    signal: null,
    output: "",
    truncated: false,
    timedOut: false,
    durationMs: 0,
    refused: true,
    text: reason.slice(0, 6000),
  };
}
