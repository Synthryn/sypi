import type { ToolsConfig } from "../../config/domains/tools.ts";
import type { JobEntity, JobStatus } from "../../state/entities.ts";

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const json = (text: string): Readonly<Record<string, unknown>> | undefined => {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
};

const STATUSES: readonly JobStatus[] = ["running", "exited", "failed", "cancelled", "timed_out"];

/** One job a `wait` call reported: as a job the Jobs views know how to word, and how long it had run. */
export interface WaitedJob {
  readonly job: JobEntity;
  readonly elapsedMs: number;
}

export interface Waited {
  readonly jobs: readonly WaitedJob[];
  readonly timedOut: boolean;
  /** Ids the call named that the session never started. */
  readonly unknown: readonly string[];
}

/** What a `wait` call returned; `undefined` while it has not, or for text that is not its result. */
export function parseWait(output: string, sessionId: string): Waited | undefined {
  const value = json(output);
  if (value === undefined || !Array.isArray(value["jobs"])) return undefined;
  const jobs: WaitedJob[] = [];
  for (const entry of value["jobs"] as unknown[]) {
    const job = record(entry);
    const status = STATUSES.find((known) => known === job?.["status"]);
    if (job === undefined || status === undefined || typeof job["jobId"] !== "string") continue;
    const elapsed = typeof job["elapsedMs"] === "number" ? job["elapsedMs"] : 0;
    jobs.push({
      elapsedMs: elapsed,
      job: {
        id: job["jobId"],
        sessionId,
        callId: "",
        label: typeof job["command"] === "string" ? job["command"] : job["jobId"],
        status,
        startedAt: 0,
        endedAt: elapsed,
        exitCode: typeof job["exitCode"] === "number" ? job["exitCode"] : null,
        signal: typeof job["signal"] === "string" ? job["signal"] : null,
        outputBytes: typeof job["outputBytes"] === "number" ? job["outputBytes"] : 0,
        tail: typeof job["tail"] === "string" ? job["tail"] : "",
      },
    });
  }
  const unknown = Array.isArray(value["unknown"])
    ? (value["unknown"] as unknown[]).filter((id): id is string => typeof id === "string")
    : [];
  return { jobs, timedOut: value["timedOut"] === true, unknown };
}

export type AskOutcome = "answered" | "skipped" | "timed-out";

export interface Answer {
  readonly outcome: AskOutcome;
  readonly question: string;
  /** Labels of the chosen options. */
  readonly selected: readonly string[];
  /** The typed answer, if any. */
  readonly text: string;
}

/** What an `ask` call returned; `undefined` while the person has not answered. */
export function parseAnswer(output: string): Answer | undefined {
  const value = json(output);
  const outcome = value?.["outcome"];
  if (
    value === undefined ||
    (outcome !== "answered" && outcome !== "skipped" && outcome !== "timed-out")
  )
    return undefined;
  const selected = Array.isArray(value["selected"])
    ? (value["selected"] as unknown[]).filter((label): label is string => typeof label === "string")
    : [];
  return {
    outcome,
    question: typeof value["question"] === "string" ? value["question"] : "",
    selected,
    text: typeof value["text"] === "string" ? value["text"] : "",
  };
}

/** The job id a background command's result names ("Started in the background as job <id>."). */
export function startedJobId(output: string): string | undefined {
  return /\bjob\s+([\w-]+)/iu.exec(output)?.[1];
}

/**
 * True when the command ran in the background: the call says so, or (a saved call keeps only the
 * program and its arguments) its result names the job it started.
 */
export const isBackground = (args: Readonly<Record<string, unknown>>, output: string): boolean =>
  args["background"] === true || /\bstarted\b[^\n]*\bjob\s+[\w-]+/iu.test(output);

/**
 * The job a background command started: by the call that started it (a saved call's id ends with
 * the id the runtime reports), else by the job id its result names.
 */
export function jobOfCall(
  jobs: readonly JobEntity[],
  toolCallId: string,
  output: string,
): JobEntity | undefined {
  const named = startedJobId(output);
  return jobs.find(
    (job) =>
      (job.callId !== "" && (toolCallId === job.callId || toolCallId.endsWith(`-${job.callId}`))) ||
      job.id === named,
  );
}

/** The header summary of a `wait`: how many jobs it reported and whether it gave up. */
export function waitSummary(output: string, tools: ToolsConfig): string {
  const waited = parseWait(output, "");
  if (waited === undefined) return tools.waitPending;
  const count =
    waited.jobs.length === 1
      ? tools.waitOne
      : tools.waitMany.replace("{n}", String(waited.jobs.length));
  return waited.timedOut ? `${count} \u00b7 ${tools.waitTimedOut}` : count;
}
