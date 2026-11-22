import type { NotificationEvent } from "../../config/domains/notifications.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/store.ts";
import type { Notice } from "./notifier.ts";

/** The notice for `event` from the settings text; `{state}` is filled in. */
export function noticeFor(config: SypiConfig, event: NotificationEvent, state = ""): Notice {
  const { title, body } = config.notifications.text[event];
  const fill = (text: string): string => text.replaceAll("{state}", state);
  return { event, title: fill(title), body: fill(body) };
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
 * duration), a failed run, a new approval request, a subscription pausing or resuming. Whatever
 * already existed when it started is not announced.
 */
export function watchEvents(deps: WatchDeps): () => void {
  const now = deps.now ?? Date.now;
  const runs = new Map<string, { status: string; startedAt: number }>();
  const approvals = new Set<string>();
  let paused = (deps.app.get().subscription?.length ?? 0) > 0;
  const say = (event: NotificationEvent, state?: string) =>
    deps.send(noticeFor(deps.config.get(), event, state));

  const seed = () => {
    const { entities } = deps.client.get();
    for (const run of Object.values(entities.runs)) {
      runs.set(run.id, { status: run.status, startedAt: now() });
    }
    for (const approval of Object.values(entities.approvals)) approvals.add(approval.id);
  };
  seed();

  const onClient = () => {
    const { entities } = deps.client.get();
    for (const run of Object.values(entities.runs)) {
      const before = runs.get(run.id);
      if (before?.status === run.status) continue;
      const startedAt = before?.startedAt ?? now();
      runs.set(run.id, { status: run.status, startedAt });
      if (run.status === "failed") say("error");
      else if (
        run.status === "done" &&
        now() - startedAt >= deps.config.get().notifications.minRunSeconds * 1000
      ) {
        say("runFinished");
      }
    }
    for (const approval of Object.values(entities.approvals)) {
      if (approvals.has(approval.id)) continue;
      approvals.add(approval.id);
      if (approval.status === "pending") say("approval");
    }
  };
  const onApp = () => {
    const nowPaused = (deps.app.get().subscription?.length ?? 0) > 0;
    if (nowPaused === paused) return;
    paused = nowPaused;
    say("subscription", paused ? "paused" : "resumed");
  };
  const stops = [deps.client.subscribe(onClient), deps.app.subscribe(onApp)];
  return () => {
    for (const stop of stops) stop();
  };
}
