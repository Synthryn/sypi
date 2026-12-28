import { LongMarkdown } from "../../ui/long-text-view.tsx";
import { useRef, useState, type ReactElement } from "react";
import {
  useRenderContext,
  type DirectHandle,
  type DirectLayoutEvent,
  type DirectScrollEvent,
} from "@synthryn/sytui";
import { isStreaming } from "../transcript/streaming.ts";
import type { ActionResult } from "../../actions/registry.ts";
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
import { Button, IconButton } from "../../ui/button.tsx";
import { TextBox } from "../../ui/text-box.tsx";
import { useShortcut } from "../../ui/shortcut.ts";
import { CardHeader } from "../../ui/card-header.tsx";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import {
  elapsedOf,
  formatElapsed,
  isActive,
  isRevivable,
  visibleAgents,
  type Subagents,
} from "./model.ts";
import { usageText } from "./usage.ts";
import { AgentRow } from "./row.tsx";
import { COLOR_CLASS } from "../todos/view.tsx";

const NONE: readonly never[] = [];

interface Props {
  readonly source: SubagentSource;
  readonly subagents: Subagents;
  /** Asks the main agent to pass a message on to an agent. */
  readonly steer: (agent: SubagentView, message: string) => ActionResult | Promise<ActionResult>;
}

/** The agents of the session: state, name, model, running time and what each is doing; a click opens one. */
export function AgentTray({ source, subagents }: Omit<Props, "steer">): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.subagents;
  const agents = useStore(source.agents, (list) => list);
  const now = useNow(agents.some(isActive), settings.tickMs);
  const shortcut = useShortcut("agents.open");
  const shown = visibleAgents(agents, now, settings);
  if (shown.length === 0) return null;
  const rows = shown.slice(0, settings.maxRows);
  const hidden = shown.length - rows.length;
  return (
    <div className={`flex flex-col px-2 ${theme.typography.chrome}`}>
      <Card compact>
        <SectionHeader
          title={settings.title}
          action={
            shown.length > 1 ? (
              <Button
                label={settings.listLabel}
                variant="quiet"
                size="compact"
                iconOnly={false}
                tabStop={false}
                {...(shortcut === undefined ? {} : { shortcut })}
                onPress={() => void subagents.showList()}
              />
            ) : undefined
          }
        />
        {rows.map((agent) => (
          <AgentRow
            key={agent.id}
            agent={agent}
            now={now}
            dense
            onPress={() => void subagents.open(agent.id)}
          />
        ))}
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
  const streaming = useStore(client, (state) => isStreaming(state, id));
  if (message === undefined) return null;
  return (
    <div className="flex flex-col">
      {blocks.map((block) =>
        block === undefined ? null : block.kind === "thinking" ? (
          <span key={block.id} className="text-subtle">
            {block.text}
          </span>
        ) : (
          <LongMarkdown key={block.id} source={block.text} streaming={streaming} />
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
  const used = usageText(agent.usage, config.stats);
  return (
    <div className="flex flex-col text-subtle">
      {agent.model !== "" && <span>{`${settings.servedBy} ${agent.model}`}</span>}
      {used !== undefined && <span>{used}</span>}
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

const atEnd = (event: DirectLayoutEvent | DirectScrollEvent): boolean =>
  event.scrollOffset.row + event.contentRect.height >= event.scrollExtent.height;

/** The transcript in a box that scrolls (wheel, PageUp/PageDown) and follows new output until scrolled up. */
function Scroller({ client, agentId }: { client: ClientStore; agentId: string }): ReactElement {
  const box = useRef<DirectHandle>(null);
  const pinned = useRef(true);
  const { rows } = useRenderContext().viewport;
  return (
    <div
      ref={box}
      className="flex flex-col overflow-y-auto"
      style={{ maxHeight: `${Math.max(5, Math.floor(rows / 2))}rem` }}
      onScroll={(event: DirectScrollEvent) => {
        pinned.current = atEnd(event);
      }}
      {...{
        onLayoutChange: (event: DirectLayoutEvent) => {
          if (pinned.current && !atEnd(event)) {
            box.current?.scrollTo(event.scrollExtent.height, { smooth: false });
          }
        },
      }}
    >
      <Entries client={client} agentId={agentId} />
    </div>
  );
}

/** One line the person types to steer a running agent; Enter sends it (to the main agent, to pass on, or straight to the agent with subagents.directSteer). */
function SteerBox({
  agent,
  steer,
}: {
  readonly agent: SubagentView;
  readonly steer: Props["steer"];
}): ReactElement {
  const { config } = useEnvironment();
  const hub = config.subagents.hub;
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const send = async (): Promise<void> => {
    if (message.trim() === "") return;
    const result = await steer(agent, message);
    setFailure(result.ok ? undefined : result.reason);
    if (result.ok) setMessage("");
  };
  return (
    <div className="flex flex-col">
      <TextBox
        label={hub.directSteer ? hub.directSteerLabel : hub.steerLabel}
        testId="agents-steer"
        value={message}
        onChange={setMessage}
        onSubmit={() => void send()}
        placeholder={hub.steerHint}
      />
      {failure !== undefined && <span className="text-danger">{failure}</span>}
    </div>
  );
}

/** The open agent's own transcript, with its tool cards, and the way to stop or close it. */
export function AgentViewer({ source, subagents, steer }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.subagents;
  const ui = useStore(subagents.ui, (state) => state);
  const agent = useStore(source.agents, (list) => list.find((item) => item.id === ui.open));
  const now = useNow(agent !== undefined && isActive(agent), settings.tickMs);
  const client = agent === undefined ? undefined : subagents.client(agent.id);
  if (!settings.enabled || agent === undefined) return null;
  const elapsed = elapsedOf(agent, now);
  return (
    <Card className={theme.typography.body}>
      <CardHeader
        lead={
          <span className={COLOR_CLASS[settings.colors[agent.state]]}>
            {settings.glyphs[agent.state]}
          </span>
        }
        title={`${settings.viewTitle} ${agent.name}`}
        closeLabel={settings.closeLabel}
        onClose={() => subagents.close()}
        onKeyDown={(event) => {
          if (event.key === "Escape") subagents.close();
        }}
      >
        {settings.showElapsed && elapsed !== undefined && <Chip text={formatElapsed(elapsed)} />}
        {isActive(agent) && (
          <IconButton
            icon="stop"
            variant="destructive"
            label={settings.stopLabel}
            onPress={() => void subagents.stop(agent.id)}
          />
        )}
        {isRevivable(agent) && settings.spawn.revive && (
          <Button
            label={settings.hub.reviveLabel}
            variant="quiet"
            size="compact"
            iconOnly={false}
            onPress={() => void subagents.revive(agent.id)}
          />
        )}
      </CardHeader>
      <ModelLine agent={agent} />
      {isActive(agent) && agent.intent !== undefined && settings.showIntent && (
        <span className="text-subtle truncate">{agent.intent}</span>
      )}
      {ui.failure !== undefined && <span className="text-danger">{ui.failure}</span>}
      {client === undefined ? (
        <span className="text-subtle">{settings.emptyView}</span>
      ) : (
        <Scroller client={client} agentId={agent.id} />
      )}
      {isActive(agent) && settings.hub.steering && <SteerBox agent={agent} steer={steer} />}
    </Card>
  );
}
