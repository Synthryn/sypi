import type { ReactElement } from "react";
import { Markdown } from "sytui";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { SubagentSource, SubagentView } from "../../runtime/subagents.ts";
import type { ClientStore } from "../../state/client-store.ts";
import {
  selectBlock,
  selectMessage,
  selectMessageIds,
  shallowEqualArray,
} from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useNow } from "../subscription/clock.ts";
import { ToolCard } from "../tool-cards/card.tsx";
import { IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import { elapsedOf, formatElapsed, isActive, visibleAgents, type Subagents } from "./model.ts";

const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

const NONE: readonly never[] = [];

interface Props {
  readonly source: SubagentSource;
  readonly subagents: Subagents;
}

/** The agents of the session: state, name, model, running time and what each is doing; a click opens one. */
export function AgentTray({ source, subagents }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.subagents;
  const agents = useStore(source.agents, (list) => list);
  const now = useNow(agents.some(isActive), settings.tickMs);
  const shown = visibleAgents(agents, now, settings);
  if (shown.length === 0) return null;
  const rows = shown.slice(0, settings.maxRows);
  const hidden = shown.length - rows.length;
  return (
    <div className={`flex flex-col px-2 ${theme.typography.chrome}`}>
      <Card compact>
        <SectionHeader title={settings.title} />
        {rows.map((agent) => {
          const elapsed = elapsedOf(agent, now);
          const notes = [
            settings.showModel && agent.model !== "" ? agent.model : "",
            settings.showIntent && isActive(agent) && agent.intent !== undefined
              ? agent.intent
              : "",
          ].filter((note) => note !== "");
          const isolated = agent.isolated === true && settings.isolatedLabel !== "";
          return (
            <ListRow
              key={agent.id}
              dense
              title={isolated ? `${agent.name} ${settings.isolatedLabel}` : agent.name}
              {...(notes.length === 0 ? {} : { subtitle: notes.join(" \u00b7 ") })}
              leading={
                <span className={COLOR_CLASS[settings.colors[agent.state]]}>
                  {settings.glyphs[agent.state]}
                </span>
              }
              {...(settings.showElapsed && elapsed !== undefined
                ? { accessory: <Chip text={formatElapsed(elapsed)} /> }
                : {})}
              onPress={() => void subagents.open(agent.id)}
            />
          );
        })}
        {hidden > 0 && <span className="text-subtle">{`+${hidden}`}</span>}
      </Card>
    </div>
  );
}

function Message({ client, id }: { client: ClientStore; id: string }): ReactElement | null {
  const message = useStore(client, (state) => selectMessage(state, id));
  const blocks = useStore(
    client,
    (state) =>
      (selectMessage(state, id)?.blockIds ?? NONE).map((blockId) => selectBlock(state, blockId)),
    shallowEqualArray,
  );
  if (message === undefined) return null;
  return (
    <div className="flex flex-col">
      {blocks.map((block) =>
        block === undefined ? null : block.kind === "thinking" ? (
          <span key={block.id} className="text-subtle">
            {block.text}
          </span>
        ) : (
          <Markdown key={block.id} source={block.text} />
        ),
      )}
      {message.toolCallIds.map((callId) => (
        <ToolCard key={callId} client={client} toolCallId={callId} kind={undefined} />
      ))}
    </div>
  );
}

function ModelLine({ agent }: { agent: SubagentView }): ReactElement | null {
  const { config } = useEnvironment();
  const settings = config.subagents;
  const passed = agent.served?.fellBackFrom ?? [];
  return (
    <div className="flex flex-col text-subtle">
      {agent.model !== "" && <span>{`${settings.servedBy} ${agent.model}`}</span>}
      {passed.length > 0 && (
        <span className="text-warning">
          {`${settings.fellBack} ${passed
            .map((note) => `${note.model} (${settings.reasons[note.reason]})`)
            .join(", ")}`}
        </span>
      )}
    </div>
  );
}

/** The newest messages of the agent's own transcript, or the empty text while it has none. */
function Entries({ client, agentId }: { client: ClientStore; agentId: string }): ReactElement {
  const { config } = useEnvironment();
  const ids = useStore(client, (state) => selectMessageIds(state, agentId));
  if (ids.length === 0) return <span className="text-subtle">{config.subagents.emptyView}</span>;
  return (
    <>
      {ids.slice(-config.subagents.viewMessages).map((id) => (
        <Message key={id} client={client} id={id} />
      ))}
    </>
  );
}

/** The open agent's own transcript, with its tool cards, and the way to stop or close it. */
export function AgentViewer({ source, subagents }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.subagents;
  const ui = useStore(subagents.ui, (state) => state);
  const agent = useStore(source.agents, (list) => list.find((item) => item.id === ui.open));
  const client = agent === undefined ? undefined : subagents.client(agent.id);
  if (!settings.enabled || agent === undefined) return null;
  const { gap } = theme.spacing[config.density];
  return (
    <Card className={theme.typography.body}>
      <div className={`flex flex-row items-center ${gap}`}>
        <span className={COLOR_CLASS[settings.colors[agent.state]]}>
          {settings.glyphs[agent.state]}
        </span>
        <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>
          {`${settings.viewTitle} ${agent.name}`}
        </span>
        {isActive(agent) && (
          <IconButton
            icon="stop"
            variant="destructive"
            label={settings.stopLabel}
            onPress={() => void subagents.stop(agent.id)}
          />
        )}
        <IconButton
          icon="close"
          variant="quiet"
          label={settings.closeLabel}
          onPress={() => subagents.close()}
        />
      </div>
      <ModelLine agent={agent} />
      {ui.failure !== undefined && <span className="text-danger">{ui.failure}</span>}
      {client === undefined ? (
        <span className="text-subtle">{settings.emptyView}</span>
      ) : (
        <Entries client={client} agentId={agent.id} />
      )}
    </Card>
  );
}
