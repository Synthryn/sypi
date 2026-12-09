import type { NotificationEvent } from "../../config/domains/notifications.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Notice } from "./notifier.ts";
import { observePaneExits } from "./pane-exits.ts";

/** The notice for `event` from the settings text; `{state}` is filled in. */
export function noticeFor(
  config: SypiConfig,
  event: NotificationEvent,
  state = "",
  sessionId?: string,
): Notice {
  const { title, body } = config.notifications.text[event];
  const fill = (text: string): string => text.replaceAll("{state}", state);
  return {
    event,
    title: fill(title),
    body: fill(body),
    ...(sessionId === undefined ? {} : { sessionId }),
  };
}

export interface WatchDeps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly send: (notice: Notice) => void;
  readonly now?: () => number;
}

/**
 * Turns what the stores report into notices: a run that finished (after the configured minimum
 * duration), a failed run, a new approval request, a new question from the agent, a plan reaching review, a subscription pausing or resuming, a
 * background job ending (a cancelled one is the person's own doing and says nothing). Whatever
 * already existed when it started is not announced.
 */
export function watchEvents(deps: WatchDeps): () => void {
  const now = deps.now ?? Date.now;
  const runs = new Map<string, { status: string; startedAt: number }>();
  const approvals = new Set<string>();
  const asks = new Set<string>();
  const jobs = new Map<string, string>();
  let paused = (deps.app.get().subscription?.length ?? 0) > 0;
  let plan = deps.app.get().planMode;
  const say = (event: NotificationEvent, state?: string, sessionId?: string) =>
    deps.send(noticeFor(deps.config.get(), event, state, sessionId));

  const seed = () => {
    const { entities } = deps.client.get();
    for (const run of Object.values(entities.runs)) {
      runs.set(run.id, { status: run.status, startedAt: now() });
    }
    for (const approval of Object.values(entities.approvals)) approvals.add(approval.id);
    for (const ask of Object.values(entities.asks)) asks.add(ask.id);
    for (const job of Object.values(entities.jobs)) jobs.set(job.id, job.status);
  };
  seed();

  const onClient = () => {
    const { entities } = deps.client.get();
    for (const run of Object.values(entities.runs)) {
      const before = runs.get(run.id);
      if (before?.status === run.status) continue;
      const startedAt = before?.startedAt ?? now();
      runs.set(run.id, { status: run.status, startedAt });
      if (run.status === "failed") say("error", undefined, run.sessionId);
      else if (
        run.status === "done" &&
        now() - startedAt >= deps.config.get().notifications.minRunSeconds * 1000
      ) {
        say("runFinished", undefined, run.sessionId);
      }
    }
    for (const approval of Object.values(entities.approvals)) {
      if (approvals.has(approval.id)) continue;
      approvals.add(approval.id);
      if (approval.status === "pending") say("approval", undefined, approval.sessionId);
    }
    for (const ask of Object.values(entities.asks)) {
      if (asks.has(ask.id)) continue;
      asks.add(ask.id);
      // Only the model's own questions: a package's permission request carries its origin.
      if (ask.status === "pending" && ask.origin === undefined)
        say("question", undefined, ask.sessionId);
    }
  };
  const onJobs = () => {
    for (const job of Object.values(deps.client.get().entities.jobs)) {
      const before = jobs.get(job.id);
      if (before === job.status) continue;
      jobs.set(job.id, job.status);
      if (job.status === "running" || job.status === "cancelled") continue;
      say("jobFinished", job.status === "exited" && job.exitCode === 0 ? "finished" : "failed");
    }
  };
  const onApp = () => {
    const phase = deps.app.get().planMode;
    if (phase !== plan) {
      plan = phase;
      if (phase === "review") say("planReady");
    }
    const nowPaused = (deps.app.get().subscription?.length ?? 0) > 0;
    if (nowPaused === paused) return;
    paused = nowPaused;
    say("subscription", paused ? "paused" : "resumed");
  };
  const stops = [
    deps.client.subscribe(onClient),
    deps.client.subscribe(onJobs),
    deps.app.subscribe(onApp),
    // A pane program that ended on its own; a pane the person closed never reaches here.
    observePaneExits(deps.app, (exit) =>
      say("paneFinished", exit.code === 0 ? "finished" : "failed"),
    ),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
