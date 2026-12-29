import { useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { SubagentSource } from "../../runtime/subagents.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { TextBox } from "../../ui/text-box.tsx";
import { fill } from "../../text/template.ts";
import { hubRows, unreadCount } from "./hub.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import { useNow } from "../subscription/clock.ts";
import { isActive, isRevivable, type Subagents } from "./model.ts";
import { AgentRow } from "./row.tsx";

const INDENT = ["", "pl-2", "pl-4", "pl-6"] as const;

interface Props {
  readonly source: SubagentSource;
  readonly subagents: Subagents;
}

/** Every agent of the session in a sheet: a press opens one, the stop icon stops it alone. */
export function AgentList({ source, subagents }: Props): ReactElement | null {
  const { config } = useEnvironment();
  const settings = config.subagents;
  const shown = useStore(subagents.ui, (state) => state.list);
  const failure = useStore(subagents.ui, (state) => state.failure);
  const inbox = useStore(subagents.ui, (state) => state.inbox);
  const [query, setQuery] = useState("");
  const agents = useStore(source.agents, (list) => list);
  const now = useNow(shown && agents.some(isActive), settings.tickMs);
  const { rows } = useRenderContext().viewport;
  if (!shown || !settings.enabled) return null;
  const hub = settings.hub;
  const listed = hubRows(agents, hub.filter ? query : "", hub.tree);
  const unread = hub.inbox ? unreadCount(inbox.entries, inbox.seen) : 0;
  return (
    <ModalSheet
      label={settings.title}
      title={settings.title}
      onClose={() => subagents.hideList()}
      width={64}
    >
      <div
        className="flex flex-col overflow-y-auto"
        style={{ maxHeight: `${Math.max(4, rows - 12)}rem` }}
      >
        {unread > 0 && (
          <span className="shrink-0 text-primary">{fill(hub.inboxLabel, { count: unread })}</span>
        )}
        {hub.filter && agents.length > 1 && (
          <TextBox
            label={hub.filterHint}
            testId="agents-filter"
            value={query}
            onChange={setQuery}
          />
        )}
        {failure !== undefined && <span className="text-danger">{failure}</span>}
        {agents.length === 0 && <span className="text-subtle">{settings.noAgents}</span>}
        {listed.map(({ agent, depth }) => (
          <div
            key={agent.id}
            className={`flex flex-row items-center ${INDENT[Math.min(depth, 3)]}`}
          >
            <div className="flex-1 min-w-0">
              <AgentRow
                agent={agent}
                now={now}
                onPress={() => void subagents.open(agent.id, true)}
              />
            </div>
            {isRevivable(agent) && settings.spawn.revive && (
              <Button
                label={`${hub.reviveLabel} ${agent.name}`}
                variant="quiet"
                size="compact"
                iconOnly={false}
                onPress={() => void subagents.revive(agent.id)}
              />
            )}
            {isActive(agent) && (
              <IconButton
                icon="stop"
                variant="quiet"
                label={`${settings.stopLabel} ${agent.name}`}
                onPress={() => void subagents.stop(agent.id)}
              />
            )}
          </div>
        ))}
      </div>
    </ModalSheet>
  );
}
