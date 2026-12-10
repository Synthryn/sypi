import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { parseCall } from "../tool-cards/model.ts";
import { ToolCard } from "../tool-cards/card.tsx";
import { COLOR_CLASS } from "./view.tsx";
import { changesOf } from "./model.ts";
import { fill } from "../../text/template.ts";
import { Capped, LESS_ONE_CELL, Rounded } from "../../ui/rounded.tsx";
import { px } from "../../ui/space.ts";

/** `tool.card.todo`: what one todo update changed, as a short list of the tasks it touched. */
export function TodoUpdateCard({
  client,
  toolCallId,
}: {
  readonly client: ClientStore;
  readonly toolCallId: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const call = useStore(client, (state) => selectToolCall(state, toolCallId));
  const { todos } = config;
  if (call === undefined) return <></>;
  if (!todos.card.enabled)
    return <ToolCard client={client} kind={undefined} toolCallId={toolCallId} />;
  const { op, changes } = changesOf(parseCall(call.name, call.input).args);
  const glyph = {
    pending: todos.glyphs.pending,
    in_progress: todos.glyphs.inProgress,
    done: todos.glyphs.done,
    dropped: todos.glyphs.dropped,
  };
  const color = {
    pending: COLOR_CLASS[todos.colors.pending],
    in_progress: COLOR_CLASS[todos.colors.inProgress],
    done: COLOR_CLASS[todos.colors.done],
    dropped: COLOR_CLASS[todos.colors.dropped],
  };
  const shown = changes.slice(0, todos.card.maxTasks);
  const hidden = changes.length - shown.length;
  const { gap, padCard } = theme.spacing[config.density];
  const failed = call.status === "failed";
  return (
    <Rounded
      fill="bg-raised"
      radius="rounded-card"
      pad={padCard}
      cellPad={px(1)}
      className="flex flex-col"
    >
      <div className={`flex flex-row items-center pb-col-1 ${gap} ${theme.typography.chrome}`}>
        <span className={`${theme.typography.strong} text-ink`}>{todos.title}</span>
        <Capped
          fill="bg-surface"
          radius="rounded-chip"
          pad="px-chip-x"
          capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
          className={`min-w-0 truncate text-subtle ${theme.typography.footnote}`}
        >
          {todos.card.labels[op]}
        </Capped>
        <span className="flex-1" />
        {failed && <span className="text-danger">{theme.icons.danger}</span>}
      </div>
      {shown.map((change, index) => (
        <div key={`${index}:${change.content}`} className="flex flex-row pl-1">
          <span className={color[change.status]}>{`${glyph[change.status]} `}</span>
          <span
            className={
              change.status === "done" || change.status === "dropped"
                ? "text-subtle line-through"
                : "text-ink"
            }
          >
            {change.content}
          </span>
        </div>
      ))}
      {hidden > 0 && todos.card.more !== "" && (
        <span className="text-subtle">{fill(todos.card.more, { count: hidden })}</span>
      )}
    </Rounded>
  );
}
