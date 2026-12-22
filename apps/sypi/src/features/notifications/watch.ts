import type { NotificationEvent } from "../../config/domains/notifications.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { QueueOutside } from "../../runtime/queue.ts";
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
  /** Runs this window sent and approvals waiting, in any session; absent without a runtime. */
  readonly outside?: Store<QueueOutside>;
  readonly now?: () => number;
}

/**
 * Turns what the stores report into notices: a run that finished (after the configured minimum
 * duration), a failed run, a new approval request, a new question from the agent, a plan reaching
 * review, a subscription pausing or resuming, a background job ending (a cancelled one is the
 * person's own doing and says nothing), and a run this window sent ending in a session it does not
 * show (one this window stopped says nothing). Whatever already existed when it started is not
 * announced.
 */
export function watchEvents(deps: WatchDeps): () => void {
  const now = deps.now ?? Date.now;
  // One entry per run of the client store, which keeps every run it was told of. `told`: the
  // window saw the ending while the run's session was shown, so the projection told it.
  const runs = new Map<
    string,
    { status: string; startedAt: number; shown: boolean; left: boolean; told: boolean }
  >();
  const approvals = new Set<string>();
  const asks = new Set<string>();
  const jobs = new Map<string, string>();
  const outside = deps.outside;
  let paused = (deps.app.get().subscription?.length ?? 0) > 0;
  let plan = deps.app.get().planMode;
  const say = (event: NotificationEvent, state?: string, sessionId?: string) =>
    deps.send(noticeFor(deps.config.get(), event, state, sessionId));

  const seed = () => {
    const { entities } = deps.client.get();
    for (const run of Object.values(entities.runs)) {
      runs.set(run.id, {
        status: run.status,
        startedAt: now(),
        shown: false,
        left: false,
        told: false,
      });
    }
    for (const approval of Object.values(entities.approvals)) approvals.add(approval.id);
    for (const ask of Object.values(entities.asks)) asks.add(ask.id);
    // A job nobody was told had ended is news, not history.
    for (const job of Object.values(entities.jobs)) if (!job.unseen) jobs.set(job.id, job.status);
  };
  seed();

  const onClient = () => {
    const { entities, activeSessionId } = deps.client.get();
    for (const run of Object.values(entities.runs)) {
      const before = runs.get(run.id);
      const here = run.sessionId === activeSessionId;
      const shown = here || before?.shown === true;
      // The window left the run's session while it ran: its ending is the queue's to tell, once,
      // even when it lands after the window is back.
      const left = before?.left === true || (!here && before?.shown === true);
      if (before?.status === run.status && before.shown === shown && before.left === left) continue;
      const startedAt = before?.startedAt ?? now();
      // A session being returned to brings its runs before it is shown: one that ended meanwhile
      // is the queue's to tell, once.
      const tells = before?.status !== run.status && here && !left;
      const told = before?.told === true || (tells && run.status !== "running");
      runs.set(run.id, { status: run.status, startedAt, shown, left, told });
      if (!tells) continue;
      if (run.status === "failed") say("error", undefined, run.sessionId);
      else if (
        run.status === "done" &&
        now() - startedAt >= deps.config.get().notifications.minRunSeconds * 1000
      ) {
        say("runFinished", "finished", run.sessionId);
      }
    }
    for (const approval of Object.values(entities.approvals)) {
      if (approvals.has(approval.id)) continue;
      approvals.add(approval.id);
      // One waiting in a session this window does not show names that session.
      const sessionId = outside?.get().approvalSessions[approval.id] ?? approval.sessionId;
      if (approval.status === "pending") say("approval", undefined, sessionId);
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
      const failed = !(job.status === "exited" && job.exitCode === 0);
      deps.send({
        ...noticeFor(
          deps.config.get(),
          "jobFinished",
          failed ? "failed" : "finished",
          job.sessionId,
        ),
        failed,
      });
    }
  };
  const onOutside = (latest: QueueOutside) => {
    const minMs = deps.config.get().notifications.minRunSeconds * 1000;
    for (const run of latest.ended) {
      // The shown session's runs are told from its projection, also when the queue's word of an
      // ending it showed arrives after the window moved on.
      if (runs.get(run.runId)?.told === true || run.sessionId === deps.client.get().activeSessionId)
        continue;
      if (run.state === "failed") say("error", undefined, run.sessionId);
      else if (run.state === "stopped") say("runFinished", "stopped", run.sessionId);
      else if (run.ranMs >= minMs) say("runFinished", "finished", run.sessionId);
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
  onJobs();
  const stops = [
    deps.client.subscribe(onClient),
    deps.client.subscribe(onJobs),
    deps.app.subscribe(onApp),
    outside?.subscribe(() => onOutside(outside.get())) ?? (() => undefined),
    // A pane program that ended on its own; a pane the person closed never reaches here.
    observePaneExits(deps.app, (exit) =>
      say("paneFinished", exit.code === 0 ? "finished" : "failed"),
    ),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
