import type { ReactElement } from "react";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { SubagentView } from "../../runtime/subagents.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { briefUsage } from "./usage.ts";
import { elapsedOf, formatElapsed, isActive } from "./model.ts";

export const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

/** One agent as a row: state glyph, name, model and what it is doing, running time; a press opens it. */
export function AgentRow({
  agent,
  now,
  dense = false,
  onPress,
}: {
  readonly agent: SubagentView;
  readonly now: number;
  readonly dense?: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.subagents;
  const elapsed = elapsedOf(agent, now);
  const notes = [
    isActive(agent) ? "" : (settings.outcomes[agent.state as keyof typeof settings.outcomes] ?? ""),
    briefUsage(agent.usage, config.stats) ?? "",
    settings.showModel && agent.model !== "" ? agent.model : "",
    settings.showIntent && isActive(agent) && agent.intent !== undefined ? agent.intent : "",
  ].filter((note) => note !== "");
  const isolated = agent.isolated === true && settings.isolatedLabel !== "";
  return (
    <ListRow
      dense={dense}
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
      onPress={onPress}
    />
  );
}
