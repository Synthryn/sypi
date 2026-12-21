import type { SideOutcome } from "../../runtime/control.ts";
import type { ClientState } from "../../state/client-store.ts";
import { conversation, newest } from "../handoff/model.ts";
import type { SideUi } from "./model.ts";

/** The side panel for a finished question. */
export function sideAnswer(id: string, question: string, outcome: SideOutcome): SideUi {
  return {
    id,
    question,
    phase:
      outcome.status === "answered"
        ? "answered"
        : outcome.status === "cancelled"
          ? "cancelled"
          : "failed",
    text:
      outcome.status === "answered"
        ? outcome.text
        : outcome.status === "failed"
          ? outcome.reason
          : "",
    ...(outcome.status !== "cancelled" && outcome.usage ? { usage: outcome.usage } : {}),
  };
}

/** The newest `limit` characters of the open conversation, for the side thread to read; undefined when there are none. */
export function sideContext(state: ClientState, limit: number): string | undefined {
  const sessionId = state.activeSessionId;
  if (sessionId === undefined || limit === 0) return undefined;
  const text = newest(conversation(state, sessionId), limit);
  return text === "" ? undefined : text;
}
