import { useEffect, type ReactElement } from "react";
import type { SubagentView } from "../../runtime/subagents.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useNow } from "../subscription/clock.ts";
import { isActive } from "./model.ts";
import { batches, liveAgents } from "./live.ts";
import { AgentRow } from "./row.tsx";

/** A task a parallel card was given. */
export interface CardTask {
  readonly role: string;
  readonly line: string;
}

/** Each task's own agent, newest first; a task no agent has started yet is a waiting row. */
function matched(agents: readonly SubagentView[], tasks: readonly CardTask[]): SubagentView[] {
  const left = [...agents];
  return tasks
    .toReversed()
    .map(({ role, line }, index): SubagentView => {
      const at = left.findLastIndex((agent) => agent.task === line);
      const [agent] = at < 0 ? [] : left.splice(at, 1);
      return (
        agent ?? {
          id: `waiting-${index}`,
          name: role,
          task: line,
          model: "",
          state: "queued",
          startedAt: undefined,
          endedAt: undefined,
          intent: undefined,
          served: undefined,
          transcript: [],
        }
      );
    })
    .toReversed();
}

function named(agents: readonly SubagentView[], labels: readonly string[]): SubagentView[] {
  const left = [...agents];
  return labels
    .flatMap((label) => {
      const at = left.findLastIndex((agent) => agent.name === label);
      return at < 0 ? [] : left.splice(at, 1);
    })
    .toReversed();
}

/**
 * The children of a parallel task card as rows; a press opens that child's transcript. While the
 * card runs these are the newest `count` children (remembered per `callId`); once it settles the
 * same rows stay, each with its outcome, running time and tokens.
 */
export function AgentStrip({
  callId,
  count,
  running,
  labels,
  tasks = [],
}: {
  readonly callId: string;
  readonly count: number;
  readonly running: boolean;
  /** The role labels the settled result names, in order. */
  readonly labels?: readonly string[];
  readonly tasks?: readonly CardTask[];
}): ReactElement | null {
  const { actions, config } = useEnvironment();
  const agents = useStore(liveAgents, (list) => list);
  const now = useNow(agents.some(isActive), config.subagents.tickMs);
  const kept = batches.get(callId);
  // A card never seen running (fast children, a reloaded session) takes the newest children named in its result.
  const settled =
    !running && kept !== undefined ? agents.filter((agent) => kept.includes(agent.id)) : undefined;
  // Rows carry their task line, so a card finds its own agents even when two cards run at once.
  const byTask = settled === undefined && tasks.length > 0 ? matched(agents, tasks) : undefined;
  const started = byTask?.filter((agent) => !agent.id.startsWith("waiting-"));
  const members =
    settled ??
    (running
      ? (byTask ?? agents.slice(-count))
      : started !== undefined && started.length > 0
        ? started
        : named(agents, labels ?? []));
  const ids = members.map((agent) => agent.id).filter((id) => !id.startsWith("waiting-"));
  const waiting = members.filter((agent) => agent.state === "queued").length;
  const idKey = ids.join("\0");
  useEffect(() => {
    if (running && idKey !== "") batches.set(callId, idKey.split("\0"));
  }, [running, callId, idKey]);
  if (members.length === 0 || actions.get("agents.open") === undefined) return null;
  return (
    <div className="flex flex-col w-full">
      {running && waiting > 0 && (
        <span className="text-subtle">
          {config.subagents.hub.waitingFormat
            .replace("{running}", String(members.filter(isActive).length - waiting))
            .replace("{waiting}", String(waiting))}
        </span>
      )}
      {members.map((agent) => (
        <AgentRow
          key={agent.id}
          agent={agent}
          now={now}
          dense
          onPress={() => {
            if (!agent.id.startsWith("waiting-")) void actions.run("agents.open", agent.id);
          }}
        />
      ))}
    </div>
  );
}
