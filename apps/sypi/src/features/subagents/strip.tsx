import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useNow } from "../subscription/clock.ts";
import { isActive } from "./model.ts";
import { liveAgents } from "./live.ts";
import { AgentRow } from "./row.tsx";

/** The newest `count` children as live rows under a running task card; a press opens that child's transcript. */
export function AgentStrip({ count }: { readonly count: number }): ReactElement | null {
  const { actions, config } = useEnvironment();
  const agents = useStore(liveAgents, (list) => list);
  const now = useNow(agents.some(isActive), config.subagents.tickMs);
  if (agents.length === 0 || actions.get("agents.open") === undefined) return null;
  return (
    <div className="flex flex-col w-full">
      {agents.slice(-count).map((agent) => (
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
