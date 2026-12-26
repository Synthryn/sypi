import type {
  ChildFallbackNote,
  ChildUsage,
  ChildWorkStatus,
} from "../../../../packages/protocol/src/child-work-contract.ts";
import { createStore, type Store } from "../state/create-store.ts";
import type { RuntimeEntry } from "./adapter.ts";
import type { ControlResult } from "./control.ts";

type SubagentState =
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
  /** The first line of the task it was given. */
  readonly task?: string;
  /** The model that serves it: the one that actually ran once known, else the role's own. */
  readonly model: string;
  readonly state: SubagentState;
  /** The run that started it: another agent, or the session's own run. */
  readonly parentId?: string;
  /** Epoch milliseconds of the first sight of it running, and of it ending. */
  readonly startedAt: number | undefined;
  readonly endedAt: number | undefined;
  /** The child works in its own git worktree. */
  readonly isolated?: boolean;
  /** What the child says it is doing now, when the source knows. */
  readonly intent: string | undefined;
  /** Set when a fallback chain was in play: which model served and which were passed over, and why. */
  readonly served:
    | { readonly model: string | null; readonly fellBackFrom: readonly ChildFallbackNote[] }
    | undefined;
  /** Tokens and cost of its provider calls so far, when the runtime reports them. */
  readonly usage?: ChildUsage;
  /** The child's own transcript, in the shape the real client and the fixture both produce. */
  readonly transcript: readonly RuntimeEntry[];
}

/** The session's children and the one thing a person can do to a single one of them. */
export interface SubagentSource {
  readonly agents: Store<readonly SubagentView[]>;
  /** Ask the runtime to stop this child and no other. */
  stop(id: string): Promise<ControlResult>;
  /** Ask the runtime to resume this finished or stopped child from its saved transcript. */
  revive(id: string): Promise<ControlResult>;
  /** Send this child one message of the person's own, queued for its next step; never interrupts it. */
  steer(id: string, text: string): Promise<ControlResult>;
  /**
   * Replaces the agents with the runtime's queue readback, then reads the own entries of every
   * child still live (and of a finished one once), so the live view streams what it does.
   */
  follow(children: readonly ChildWorkStatus[], now: number): void;
}

/** Reads one child's own transcript entries; `undefined` when the runtime does not know it. */
export type SubagentRead = (childRunId: string) => Promise<readonly RuntimeEntry[] | undefined>;

export type SubagentCall = (
  method: "client.child.stop" | "client.child.revive" | "client.child.steer",
  params: { readonly childRunId: string; readonly text?: string },
) => Promise<ControlResult>;

const NOT_CONNECTED: ControlResult = { ok: false, reason: "no runtime is connected" };

/**
 * Without `call` (the fixture) nothing is stoppable by the runtime and `stop` says so; without
 * `read` an agent's transcript is only its final result.
 */
export function createSubagentSource(call?: SubagentCall, read?: SubagentRead): SubagentSource {
  const agents = createStore<readonly SubagentView[]>([]);
  const entries = new Map<string, readonly RuntimeEntry[]>();
  /** Finished children whose entries were read after they ended. */
  const settled = new Set<string>();
  const reading = new Set<string>();
  /** Children asked for again while a read was in flight: that read may predate their end. */
  const again = new Map<string, boolean>();
  let latest: readonly ChildWorkStatus[] = [];
  const refresh = (id: string, finished: boolean): void => {
    if (read === undefined) return;
    if (reading.has(id)) {
      again.set(id, finished || again.get(id) === true);
      return;
    }
    reading.add(id);
    void (async () => {
      try {
        const list = await read(id);
        if (list !== undefined) {
          entries.set(id, list);
          if (finished) settled.add(id);
          agents.set(agentsFromQueue(latest, agents.get(), Date.now(), entries));
        }
      } catch {
        // The next readback asks again.
      } finally {
        reading.delete(id);
        const next = again.get(id);
        again.delete(id);
        if (next !== undefined) refresh(id, next);
      }
    })();
  };
  return {
    agents,
    stop: (id) => call?.("client.child.stop", { childRunId: id }) ?? Promise.resolve(NOT_CONNECTED),
    revive: (id) =>
      call?.("client.child.revive", { childRunId: id }) ?? Promise.resolve(NOT_CONNECTED),
    steer: (id, text) =>
      call?.("client.child.steer", { childRunId: id, text }) ?? Promise.resolve(NOT_CONNECTED),
    follow(children, now) {
      latest = children;
      agents.set(agentsFromQueue(children, agents.get(), now, entries));
      for (const child of children) {
        const id = child.child.execution.runId;
        const finished = child.lifecycle === "terminal";
        if (!finished || !settled.has(id)) refresh(id, finished);
      }
    },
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
 * The runtime's queue readback as agents; a child's own `entries` win over its bare result text. Start and end times are when this client first saw the
 * child running or finished (the readback carries no clock), carried over from `previous`.
 */
export function agentsFromQueue(
  children: readonly ChildWorkStatus[],
  previous: readonly SubagentView[],
  now: number,
  entries: ReadonlyMap<string, readonly RuntimeEntry[]> = new Map(),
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
      ...(child.task === undefined ? {} : { task: child.task }),
      parentId: child.parent.execution.runId,
      model: child.served?.model ?? child.model ?? "",
      state,
      startedAt: before?.startedAt ?? (state === "queued" ? undefined : now),
      endedAt: before?.endedAt ?? (ended ? now : undefined),
      ...(child.isolated === true ? { isolated: true } : {}),
      intent: child.intent,
      served: child.served,
      ...(child.usage === undefined ? {} : { usage: child.usage }),
      transcript:
        entries.get(id) ??
        (child.resultText === undefined
          ? []
          : [
              {
                id: `${id}:result`,
                kind: "assistant",
                status: "completed",
                content: child.resultText,
              },
            ]),
    };
  });
}
