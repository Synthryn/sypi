import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";

/** Whether the session has a run in progress. */
export const useRunning = (client: ClientStore, sessionId: string): boolean =>
  useStore(client, (state) =>
    Object.values(state.entities.runs).some(
      (run) => run.sessionId === sessionId && run.status === "running",
    ),
  );
