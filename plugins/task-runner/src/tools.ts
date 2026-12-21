import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { argvOf, type Task } from "./discover.ts";
import { Refusal, textOf, type Job, type ReadyProbe } from "./jobs.ts";

export type Args = { readonly [key: string]: PluginHostJson };

const string = (value: unknown, name: string, max: number): string => {
  if (typeof value !== "string" || value === "" || value.length > max || value.includes("\0"))
    throw new Refusal(`Invalid ${name}`);
  return value;
};
const whole = (value: unknown, name: string, min: number, max: number): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Refusal(`${name} must be a whole number from ${min} to ${max}`);
  return value;
};

/** A tool call's arguments checked against what its schema allows. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  // Checked above to be a plain object; `Array.isArray` does not narrow a readonly array away.
  return input as Args;
}

export const parse = {
  name: (args: Args) => string(args["name"], "name", 120),
  job: (args: Args) => string(args["job"], "job", 32),
  waitSeconds: (args: Args) => whole(args["waitSeconds"], "waitSeconds", 0, 300),
  ready: (args: Args): ReadyProbe | null => {
    const log = args["readyLog"];
    const port = whole(args["readyPort"], "readyPort", 1, 65535) ?? null;
    if (log === undefined) return port === null ? null : { log: null, port };
    let pattern: RegExp;
    try {
      pattern = new RegExp(string(log, "readyLog", 200), "mu");
    } catch {
      throw new Refusal("readyLog is not a valid regular expression");
    }
    return { log: pattern, port };
  },
  background: (args: Args) => {
    const value = args["background"];
    if (value !== undefined && typeof value !== "boolean")
      throw new Refusal("background must be true or false");
    return value === true;
  },
  args: (args: Args): string[] => {
    const value = args["args"];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 32)
      throw new Refusal("args must be a list of up to 32 strings");
    return value.map((item) => {
      if (typeof item !== "string" || item.length > 512 || item.includes("\0"))
        throw new Refusal("Every argument must be a string of up to 512 characters");
      return item;
    });
  },
  action: (args: Args): "name" | "attach" | "restart" => {
    const value = args["action"];
    if (value !== "name" && value !== "attach" && value !== "restart")
      throw new Refusal("action must be name, attach or restart");
    return value;
  },
  serviceName: (args: Args) => string(args["name"], "name", 32),
  source: (args: Args): string =>
    args["source"] === undefined ? "" : string(args["source"], "source", 32),
  filter: (args: Args): string =>
    args["filter"] === undefined ? "" : string(args["filter"], "filter", 120),
};

/** How long a run took, as people say it: 0.4 s, 12 s, 3 min 5 s. */
export function span(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 120 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export const durationOf = (job: Job, now: number): number => (job.endedAt ?? now) - job.startedAt;

/** The command-output result: one job's state and the end of its output. */
export function jobResult(job: Job, now: number, ready?: boolean): PluginHostJson {
  return {
    ...(ready === undefined ? {} : { ready }),
    job: job.id,
    task: job.taskId,
    command: job.command,
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    stdout: textOf(job.stdout),
    stderr: textOf(job.stderr),
    truncated: job.truncated,
    timedOut: job.status === "timed_out",
    durationMs: Math.min(durationOf(job, now), 86_400_000),
    refused: false,
  };
}

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to
 * it only as "denied by policy", so the reason travels in an ordinary result instead.
 */
export function refused(reason: string): PluginHostJson {
  return {
    job: "",
    task: "",
    command: "",
    status: "refused",
    exitCode: null,
    signal: null,
    stdout: "",
    stderr: reason,
    truncated: false,
    timedOut: false,
    durationMs: 0,
    refused: true,
  };
}

/** How a task last ended, in a few words, or "" when it has not run. */
export function lastRun(job: Job | undefined, now: number): string {
  if (!job) return "";
  if (job.status === "running") return `running ${span(now - job.startedAt)}`;
  const how =
    job.status === "timed_out"
      ? "timed out"
      : job.status === "stopped"
        ? "stopped"
        : job.status === "failed"
          ? "could not start"
          : `exit ${job.exitCode ?? job.signal ?? "?"}`;
  return `${how} · ${span(durationOf(job, now))}`;
}

const MAX_ROWS = 200;

/** The task list as the table card reads it: one row per task. */
export function listResult(
  tasks: readonly Task[],
  config: Configuration,
  last: (taskId: string) => Job | undefined,
  now: number,
  source: string,
  filter: string,
): PluginHostJson {
  const wanted = filter.toLowerCase();
  const shown = tasks
    .filter(
      (task) =>
        (source === "" || task.source === source) &&
        (wanted === "" || `${task.id} ${task.description}`.toLowerCase().includes(wanted)),
    )
    .toSorted((a, b) => Number(isFavorite(config, b)) - Number(isFavorite(config, a)));
  const rows = shown
    .slice(0, MAX_ROWS)
    .map((task) => [
      task.id.slice(0, 120),
      argvOf(task, []).join(" ").slice(0, 160),
      task.description.slice(0, 160),
      lastRun(last(task.id), now),
      isFavorite(config, task) ? "yes" : "",
    ]);
  return {
    type: "tasks",
    summary:
      shown.length === 0
        ? "No tasks found. Sources: package.json scripts, Makefile, justfile, Taskfile, cargo aliases, pyproject scripts, mise."
        : `${shown.length} task${shown.length === 1 ? "" : "s"}. Run one with tasks.run using its id.`,
    count: shown.length,
    columns: ["task", "command", "about", "last run", "fav"],
    rows,
    truncated: shown.length > rows.length,
  };
}

/** The services as the table card reads them: one row per service, whichever session started it. */
export function servicesResult(
  services: readonly Job[],
  session: string,
  now: number,
): PluginHostJson {
  const rows = services
    .slice(-MAX_ROWS)
    .map((job) => [
      (job.service ?? "").slice(0, 32),
      job.name.slice(0, 120),
      job.id,
      lastRun(job, now),
      job.session === session ? "this session" : "another session",
    ]);
  return {
    type: "services",
    summary:
      rows.length === 0
        ? "No services. Name a running task with tasks.service (action name)."
        : `${rows.length} service${rows.length === 1 ? "" : "s"}. Read one with tasks.output, stop it with tasks.stop, or use tasks.service to attach or restart it.`,
    count: rows.length,
    columns: ["service", "task", "job", "status", "started in"],
    rows,
    truncated: services.length > rows.length,
  };
}

export const isFavorite = (config: Configuration, task: Task): boolean =>
  config.favorites.includes(task.id) || config.favorites.includes(task.name);
