import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";

/** The connection is gone, so nothing shown as running can be followed any more. */
export function endRuns(client: ClientStore): void {
  const entities = client.pending();
  const seqs = new Map<string, number>();
  const events: UiEvent[] = [];
  for (const run of Object.values(entities.runs)) {
    if (run.status !== "running") continue;
    const { sessionId } = run;
    const seq = (seqs.get(sessionId) ?? entities.sessions[sessionId]?.cursor ?? 0) + 1;
    seqs.set(sessionId, seq);
    events.push({ type: "run.finished", runId: run.id, status: "cancelled", sessionId, seq });
  }
  if (events.length > 0) client.push(...events);
}
