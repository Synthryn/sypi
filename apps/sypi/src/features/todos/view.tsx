import type { ReactElement } from "react";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { TodoPhase, TodoStatus } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";

/** Drawer name under which a session remembers that its todo list is collapsed. */
export const COLLAPSED = "todos.collapsed";

const NONE: readonly TodoPhase[] = [];

const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

export function TodoList({ client }: { readonly client: ClientStore }): ReactElement | null {
  const { theme, config } = useEnvironment();
  const phases = useStore(client, (state) =>
    state.activeSessionId === undefined
      ? NONE
      : (state.entities.activity[state.activeSessionId]?.todos ?? NONE),
  );
  const collapsed = useStore(client, (state) =>
    state.activeSessionId === undefined
      ? false
      : COLLAPSED in selectSessionUi(state, state.activeSessionId).drawers,
  );
  const { todos } = config;
  const total = phases.reduce((sum, phase) => sum + phase.items.length, 0);
  if (!todos.enabled || total === 0) return null;
  const done = phases.reduce(
    (sum, phase) => sum + phase.items.filter((item) => item.status === "done").length,
    0,
  );
  const glyph: Record<TodoStatus, string> = {
    pending: todos.glyphs.pending,
    in_progress: todos.glyphs.inProgress,
    done: todos.glyphs.done,
    dropped: todos.glyphs.dropped,
  };
  const color: Record<TodoStatus, string> = {
    pending: COLOR_CLASS[todos.colors.pending],
    in_progress: COLOR_CLASS[todos.colors.inProgress],
    done: COLOR_CLASS[todos.colors.done],
    dropped: COLOR_CLASS[todos.colors.dropped],
  };
  return (
    <div className={`flex flex-col px-2 ${theme.typography.chrome}`}>
      <span className={`${theme.typography.strong} text-ink`}>
        {`${collapsed ? todos.glyphs.closed : todos.glyphs.open} ${todos.title} ${done}/${total}`}
      </span>
      {collapsed
        ? null
        : phases.map((phase) => (
            <div key={phase.name} className="flex flex-col">
              <span className="text-subtle">{phase.name}</span>
              {phase.items.map((item, index) => (
                <div key={`${index}:${item.content}`} className="flex flex-row">
                  <span className={color[item.status]}>{`${glyph[item.status]} `}</span>
                  <span className="text-ink">{item.content}</span>
                </div>
              ))}
            </div>
          ))}
    </div>
  );
}
