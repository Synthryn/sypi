import type { ActionResult } from "../../actions/registry.ts";
import type { JobState, JobsConfig } from "../../config/domains/jobs.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ControlResult, RuntimeControl } from "../../runtime/control.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import type { JobEntity } from "../../state/entities.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

export const JOB_ACTIONS = {
  open: "jobs.open",
  close: "jobs.close",
  cancel: "jobs.cancel",
} as const;

export const isRunning = (job: JobEntity): boolean => job.status === "running";

/** How the job reads: exit 0 is done, any other exit or a runtime failure is failed. */
export function stateOf(job: JobEntity): JobState {
  if (job.status === "running") return "running";
  if (job.status === "cancelled" || job.status === "timed_out") return job.status;
  return job.status === "exited" && job.exitCode === 0 ? "done" : "failed";
}

/** The status chip: the configured words with `{code}` replaced by the exit code (a dash with none). */
export function chipText(job: JobEntity, config: JobsConfig, ascii = false): string {
  return fill(config.chips[stateOf(job)], { code: job.exitCode ?? (ascii ? "-" : "\u2013") });
}

/** The active session's jobs in the order they started; the same array while they are unchanged. */
export function selectJobs(state: ClientState): readonly JobEntity[] {
  const sessionId = state.activeSessionId;
  return sessionId === undefined
    ? NONE
    : Object.values(state.entities.jobs).filter((job) => job.sessionId === sessionId);
}
const NONE: readonly JobEntity[] = [];

/** The jobs the tray lists: running ones first, then finished ones still inside the hide window, newest first. */
export function visibleJobs(
  jobs: readonly JobEntity[],
  now: number,
  config: JobsConfig,
): readonly JobEntity[] {
  if (!config.enabled) return NONE;
  const keep = config.hideFinishedSeconds * 1000;
  const finished = jobs
    .filter(
      (job) => !isRunning(job) && (keep === 0 || job.endedAt === null || now - job.endedAt < keep),
    )
    .toSorted((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  return [...jobs.filter(isRunning), ...finished];
}

/** Milliseconds until the next finished job leaves the hide window, or `undefined` with none due. */
export function nextExpiry(
  jobs: readonly JobEntity[],
  now: number,
  config: JobsConfig,
): number | undefined {
  if (!config.enabled || config.hideFinishedSeconds === 0) return undefined;
  const keep = config.hideFinishedSeconds * 1000;
  let due: number | undefined;
  for (const job of jobs) {
    if (isRunning(job) || job.endedAt === null) continue;
    const left = job.endedAt + keep - now;
    if (left > 0 && (due === undefined || left < due)) due = left;
  }
  return due;
}

export const elapsedOf = (job: JobEntity, now: number): number =>
  Math.max(0, (job.endedAt ?? now) - job.startedAt);

/** The last `count` non-empty lines of `text`, trailing spaces trimmed. */
export function lastLines(text: string, count: number): readonly string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-count);
}

/** The status segment's text, or `null` (hidden) with nothing to show. */
export function segmentText(
  jobs: readonly JobEntity[],
  now: number,
  config: JobsConfig,
): string | null {
  const shown = visibleJobs(jobs, now, config);
  const running = shown.filter(isRunning).length;
  if (running === 0 && !(config.segmentWhenIdle && shown.length > 0)) return null;
  return fill(config.segmentFormat, {
    label: config.segmentLabel,
    running,
    total: shown.length,
  });
}

/** What the viewer has of the open job's output. */
export interface JobOutputView {
  readonly status: "loading" | "ready" | "failed";
  /** The newest part of the output, as loaded. */
  readonly text: string;
  /** Older output exists that was not loaded. */
  readonly earlier: boolean;
  readonly reason: string | undefined;
}

export interface JobUi {
  /** The job the viewer shows. */
  readonly open: string | undefined;
  readonly output: JobOutputView;
  readonly failure: string | undefined;
}

const BLANK_OUTPUT: JobOutputView = {
  status: "loading",
  text: "",
  earlier: false,
  reason: undefined,
};
const CLOSED: JobUi = { open: undefined, output: BLANK_OUTPUT, failure: undefined };

export interface Jobs {
  readonly ui: Store<JobUi>;
  /** Opens the viewer on the job `ref` names (an id, a label word or a 1-based position); none picks the newest running one. */
  open(ref?: string): ActionResult;
  close(): void;
  /** Stops the job `ref` names, the open one when `ref` is omitted. */
  cancel(ref?: string): Promise<ActionResult>;
  /** Loads the open job's newest output; a running job calls it again as it writes. */
  refresh(): Promise<void>;
  /** Follows the transcript so the open view closes with its job and reloads as it writes. */
  watch(): () => void;
}

export function findJob(
  jobs: readonly JobEntity[],
  ref: string | undefined,
  fallback: (job: JobEntity) => boolean,
): JobEntity | undefined {
  const wanted = ref?.trim().toLowerCase() ?? "";
  if (wanted === "") return jobs.findLast(fallback) ?? jobs.at(-1);
  const position = /^\d+$/u.test(wanted) ? jobs[Number(wanted) - 1] : undefined;
  return (
    position ??
    jobs.find((job) => job.id === ref?.trim()) ??
    jobs.findLast((job) => job.label.toLowerCase().includes(wanted))
  );
}

export function createJobs(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly config: Store<SypiConfig>;
}): Jobs {
  const { client, control, config } = deps;
  const ui = createStore<JobUi>(CLOSED);
  const jobs = (): readonly JobEntity[] => selectJobs(client.get());
  const openJob = (): JobEntity | undefined => jobs().find((job) => job.id === ui.get().open);
  let loading = 0;

  async function refresh(): Promise<void> {
    const job = openJob();
    if (job === undefined) return;
    if (control.jobOutput === undefined) {
      ui.set((state) => ({
        ...state,
        output: { ...BLANK_OUTPUT, status: "failed", reason: "the runtime cannot read job output" },
      }));
      return;
    }
    const bytes = config.get().jobs.viewBytes;
    const from = Math.max(0, job.outputBytes - bytes);
    const ticket = ++loading;
    const result = await control.jobOutput(job.id, from, bytes);
    // A reload that was overtaken, or for a job no longer open, is dropped.
    if (ticket !== loading || ui.get().open !== job.id) return;
    ui.set((state) => ({
      ...state,
      output: result.ok
        ? {
            status: "ready",
            text: result.range.text,
            earlier: result.range.offset > 0,
            reason: undefined,
          }
        : {
            status: "failed",
            text: state.output.text,
            earlier: state.output.earlier,
            reason: result.reason,
          },
    }));
  }

  // The output reloads when the job reports more of it (or ends); a vanished job closes the view.
  let reported = -1;
  let reportedStatus: string | undefined;
  const sync = (): void => {
    const id = ui.get().open;
    if (id === undefined) return;
    const job = openJob();
    if (job === undefined) {
      jobsApi.close();
      return;
    }
    if (job.outputBytes === reported && job.status === reportedStatus) return;
    reported = job.outputBytes;
    reportedStatus = job.status;
    void refresh();
  };

  const jobsApi: Jobs = {
    ui,
    open(ref) {
      const job = findJob(jobs(), ref, isRunning);
      if (job === undefined) {
        return {
          ok: false,
          reason: ref === undefined ? "No background jobs yet." : `No job matches "${ref}".`,
        };
      }
      reported = -1;
      reportedStatus = undefined;
      ui.set({ open: job.id, output: BLANK_OUTPUT, failure: undefined });
      sync();
      return { ok: true };
    },
    close() {
      loading += 1;
      ui.set(CLOSED);
    },
    async cancel(ref) {
      const job =
        ref === undefined && ui.get().open !== undefined
          ? openJob()
          : findJob(jobs().filter(isRunning), ref, isRunning);
      if (job === undefined || !isRunning(job)) {
        const reason = "No running job to cancel.";
        ui.set((state) => ({ ...state, failure: reason }));
        return { ok: false, reason };
      }
      const result: ControlResult =
        control.cancelJob === undefined
          ? { ok: false, reason: "the runtime cannot cancel jobs" }
          : await control.cancelJob(job.id);
      ui.set((state) => ({ ...state, failure: result.ok ? undefined : result.reason }));
      return result;
    },
    refresh,
    watch: () => client.subscribe(sync),
  };
  return jobsApi;
}
