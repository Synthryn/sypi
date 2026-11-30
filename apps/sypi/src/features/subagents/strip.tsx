import { useEffect, type ReactElement } from "react";
import type { SubagentView } from "../../runtime/subagents.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useNow } from "../subscription/clock.ts";
import { isActive } from "./model.ts";
import { batches, liveAgents } from "./live.ts";
import { AgentRow } from "./row.tsx";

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
}: {
  readonly callId: string;
  readonly count: number;
  readonly running: boolean;
  /** The role labels the settled result names, in order. */
  readonly labels?: readonly string[];
}): ReactElement | null {
  const { actions, config } = useEnvironment();
  const agents = useStore(liveAgents, (list) => list);
  const now = useNow(agents.some(isActive), config.subagents.tickMs);
  const kept = batches.get(callId);
  // A card never seen running (fast children, a reloaded session) takes the newest children named in its result.
  const members = running
    ? agents.slice(-count)
    : kept !== undefined
      ? agents.filter((agent) => kept.includes(agent.id))
      : named(agents, labels ?? []);
  const ids = members.map((agent) => agent.id);
  const idKey = ids.join("\0");
  useEffect(() => {
    if (running && idKey !== "") batches.set(callId, idKey.split("\0"));
  }, [running, callId, idKey]);
  if (members.length === 0 || actions.get("agents.open") === undefined) return null;
  return (
    <div className="flex flex-col w-full">
      {members.map((agent) => (
        <AgentRow
          key={agent.id}
          agent={agent}
          now={now}
          dense
          onPress={() => void actions.run("agents.open", agent.id)}
        />
      ))}
    </div>
  );
}
