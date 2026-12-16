import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { showToast } from "./hub.ts";
import { fill } from "../../text/template.ts";

/**
 * A toast when a background job ends: well (success) or not (danger), and a click opens the job.
 * A cancelled job is the person's own doing and says nothing, and jobs that already existed when
 * the client started are not announced.
 */
export function watchJobs(deps: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
}): () => void {
  const seen = new Map<string, string>();
  const check = (): void => {
    const { entities, activeSessionId } = deps.client.get();
    for (const job of Object.values(entities.jobs)) {
      const before = seen.get(job.id);
      seen.set(job.id, job.status);
      // The bar counts the workspace's jobs; a toast is for the ones of the session being read. A
      // job first heard of already over is news only when no window was told it ended.
      if (
        (before === undefined && job.unseen !== true) ||
        before === job.status ||
        job.sessionId !== activeSessionId
      )
        continue;
      if (job.status === "running" || job.status === "cancelled") continue;
      const ok = job.status === "exited" && job.exitCode === 0;
      const words = deps.config.get().toasts;
      showToast(deps.app, {
        tone: ok ? "success" : "danger",
        text: fill(ok ? words.jobFinished : words.jobFailed, { label: job.label }),
        actionId: "jobs.open",
        argument: job.id,
      });
    }
  };
  // A job nobody was told had ended is news, not history.
  for (const job of Object.values(deps.client.get().entities.jobs))
    if (!job.unseen) seen.set(job.id, job.status);
  check();
  return deps.client.subscribe(check);
}
