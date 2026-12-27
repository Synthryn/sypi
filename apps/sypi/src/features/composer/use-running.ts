import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";

/** Whether the session has a run in progress. */
export const isRunning = (state: ClientState, sessionId: string): boolean =>
  Object.values(state.entities.runs).some(
    (run) => run.sessionId === sessionId && run.status === "running",
  );

export const useRunning = (client: ClientStore, sessionId: string): boolean =>
  useStore(client, (state) => isRunning(state, sessionId));
