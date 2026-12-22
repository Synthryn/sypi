import type { ClientStore } from "../../state/client-store.ts";
import type { TodoPhase } from "../../state/entities.ts";

/**
 * When each task of a session was first seen done. The agent's list carries no times, so a task
 * already done when the session was opened counts from then.
 */
export interface DoneClock {
  /** Epoch milliseconds, or `undefined` for a task that is not done. */
  since(sessionId: string, phase: string, content: string): number | undefined;
}

export const cardKey = (phase: string, content: string): string => `${phase}\u0000${content}`;
const clocks = new WeakMap<ClientStore, DoneClock>();

/**
 * The one clock of a client, shared by the list and the board. It listens for as long as the
 * client lives, so the first caller's `clock` is the one it keeps.
 */
export function doneClock(client: ClientStore, clock: () => number = () => Date.now()): DoneClock {
  const known = clocks.get(client);
  if (known !== undefined) return known;
  const seen = new Map<string, Map<string, number>>();
  const read = (): void => {
    const { entities } = client.get();
    const now = clock();
    for (const [sessionId, activity] of Object.entries(entities.activity)) {
      let session = seen.get(sessionId);
      if (session === undefined) seen.set(sessionId, (session = new Map()));
      const live = new Set<string>();
      for (const phase of activity.todos) {
        for (const item of phase.items) {
          if (item.status !== "done") continue;
          const id = cardKey(phase.name, item.content);
          live.add(id);
          if (!session.has(id)) session.set(id, now);
        }
      }
      for (const id of session.keys()) if (!live.has(id)) session.delete(id);
    }
  };
  read();
  client.subscribe(read);
  const made: DoneClock = {
    since: (sessionId, phase, content) => seen.get(sessionId)?.get(cardKey(phase, content)),
  };
  clocks.set(client, made);
  return made;
}

/** Whether a task that finished at `since` has been done for `seconds` (0: never cleared). */
export const cleared = (since: number | undefined, seconds: number, now: number): boolean =>
  seconds > 0 && since !== undefined && now - since >= seconds * 1000;

/** Whether some done task is still waiting to be cleared, so the view must redraw as time passes. */
export function clearing(
  phases: readonly TodoPhase[],
  seconds: number,
  since: (phase: string, content: string) => number | undefined,
  now: number,
): boolean {
  return (
    seconds > 0 &&
    phases.some((phase) =>
      phase.items.some(
        (item) => item.status === "done" && !cleared(since(phase.name, item.content), seconds, now),
      ),
    )
  );
}
