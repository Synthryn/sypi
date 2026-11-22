import type {
  ChildFallbackNote,
  ChildWorkStatus,
} from "../../../../packages/protocol/src/child-work-contract.ts";
import { createStore, type Store } from "../state/store.ts";
import type { RuntimeEntry } from "./adapter.ts";
import type { ControlResult } from "./control.ts";

export type SubagentState =
  | "queued"
  | "running"
  | "stopping"
  | "completed"
  | "failed"
  | "stopped"
  | "unknown";

/** One child run of the session, as the surfaces show it. */
export interface SubagentView {
  /** The runtime's run ID of the child. */
  readonly id: string;
  /** The role's label. */
  readonly name: string;
  /** The model that serves it: the one that actually ran once known, else the role's own. */
  readonly model: string;
  readonly state: SubagentState;
  /** Epoch milliseconds of the first sight of it running, and of it ending. */
  readonly startedAt: number | undefined;
  readonly endedAt: number | undefined;
  /** What the child says it is doing now, when the source knows. */
  readonly intent: string | undefined;
  /** Set when a fallback chain was in play: which model served and which were passed over, and why. */
  readonly served:
    | { readonly model: string | null; readonly fellBackFrom: readonly ChildFallbackNote[] }
    | undefined;
  /** The child's own transcript, in the shape the real client and the fixture both produce. */
  readonly transcript: readonly RuntimeEntry[];
}

/** The session's children and the one thing a person can do to a single one of them. */
export interface SubagentSource {
  readonly agents: Store<readonly SubagentView[]>;
  /** Ask the runtime to stop this child and no other. */
  stop(id: string): Promise<ControlResult>;
}

export type SubagentCall = (
  method: "client.child.stop",
  params: { readonly childRunId: string },
) => Promise<ControlResult>;

const NOT_CONNECTED: ControlResult = { ok: false, reason: "no runtime is connected" };

/** Without `call` (the fixture) nothing is stoppable by the runtime; `stop` says so. */
export function createSubagentSource(call?: SubagentCall): SubagentSource {
  return {
    agents: createStore<readonly SubagentView[]>([]),
    stop: (id) => call?.("client.child.stop", { childRunId: id }) ?? Promise.resolve(NOT_CONNECTED),
  };
}

function stateOf(child: ChildWorkStatus): SubagentState {
  if (child.lifecycle !== "terminal") return child.lifecycle;
  switch (child.outcome) {
    case "completed":
      return "completed";
    case "interrupted":
      return "stopped";
    case "failed":
    case "denied":
      return "failed";
    default:
      return "unknown";
  }
}

/**
 * The runtime's queue readback as agents. Start and end times are when this client first saw the
 * child running or finished (the readback carries no clock), carried over from `previous`.
 */
export function agentsFromQueue(
  children: readonly ChildWorkStatus[],
  previous: readonly SubagentView[],
  now: number,
): SubagentView[] {
  const known = new Map(previous.map((agent) => [agent.id, agent]));
  return children.map((child) => {
    const id = child.child.execution.runId;
    const before = known.get(id);
    const state = stateOf(child);
    const ended =
      state === "completed" || state === "failed" || state === "stopped" || state === "unknown";
    return {
      id,
      name: child.roleLabel,
      model: child.served?.model ?? child.model ?? "",
      state,
      startedAt: before?.startedAt ?? (state === "queued" ? undefined : now),
      endedAt: before?.endedAt ?? (ended ? now : undefined),
      intent: undefined,
      served: child.served,
      transcript:
        child.resultText === undefined
          ? []
          : [
              {
                id: `${id}:result`,
                kind: "assistant",
                status: "completed",
                content: child.resultText,
              },
            ],
    };
  });
}
