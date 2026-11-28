import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { TodoPhase, TodoStatus } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { COLLAPSED, fill, flipDrawer, phaseCollapsed, phaseDone, phaseKey } from "./model.ts";
import { Prose } from "../../text/prose.tsx";
import { Card } from "../ui.tsx";
import { BOARD_OPEN } from "./board/model.ts";

const Plain = ({ children }: { readonly children: ReactNode }): ReactElement => <>{children}</>;

const NONE: readonly TodoPhase[] = [];
const NO_DRAWERS: Readonly<Record<string, true>> = {};

export const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

/** The active session's todo phases. */
export const selectPhases = (state: ReturnType<ClientStore["get"]>): readonly TodoPhase[] =>
  state.activeSessionId === undefined
    ? NONE
    : (state.entities.activity[state.activeSessionId]?.todos ?? NONE);

export const countTodos = (phases: readonly TodoPhase[]): number =>
  phases.reduce((sum, phase) => sum + phase.items.length, 0);

/**
 * Where the stack is drawn: `bottom` above the composer (one line on a narrow terminal),
 * `sidebar` as a column of the right sidebar.
 */
export type TodoPlacement = "bottom" | "sidebar";

export function TodoList({
  client,
  placement,
}: {
  readonly client: ClientStore;
  readonly placement: TodoPlacement;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const phases = useStore(client, selectPhases);
  const drawers = useStore(client, (state) =>
    state.activeSessionId === undefined
      ? NO_DRAWERS
      : selectSessionUi(state, state.activeSessionId).drawers,
  );
  const collapsed = COLLAPSED in drawers;
  const { todos, todoBoard } = config;
  const total = countTodos(phases);
  if (!todos.enabled || total === 0) return null;
  const items = phases.flatMap((phase) => phase.items);
  const done = items.filter((item) => item.status === "done").length;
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
  const heading = `${collapsed ? todos.glyphs.closed : todos.glyphs.open} ${todos.title} ${done}/${total}`;
  const summary = placement === "bottom" && columns < config.layout.todoSummaryBelowColumns;
  if (summary) {
    const current = items.find((item) => item.status === "in_progress");
    return (
      <div className={`flex flex-row gap-2 px-2 ${theme.typography.chrome}`}>
        <Prose text={heading} className={`${theme.typography.strong} text-ink shrink-0`} />
        {current !== undefined && (
          <Prose
            text={`${glyph.in_progress} ${current.content}`}
            className={`${color.in_progress} truncate`}
          />
        )}
      </div>
    );
  }
  const Frame = placement === "sidebar" ? Card : Plain;
  return (
    <div
      className={`flex flex-col ${placement === "sidebar" ? "px-1" : "px-2"} ${theme.typography.chrome}`}
    >
      <Frame>
        <div className="flex flex-row gap-2">
          <button
            className="text-left flex-1 min-w-0"
            onClick={() => flipDrawer(client, COLLAPSED)}
          >
            <Prose text={heading} className={`${theme.typography.strong} text-ink`} />
          </button>
          {todoBoard.enabled && (
            <button className="text-accent shrink-0" onClick={() => void actions.run(BOARD_OPEN)}>
              {todoBoard.openLabel}
            </button>
          )}
        </div>
        {collapsed
          ? null
          : phases.map((phase) => {
              const shut = phaseCollapsed(phase, phaseKey(phase.name) in drawers, todos);
              const count = fill(todos.phase.count, {
                done: phaseDone(phase),
                total: phase.items.length,
              });
              const name = `${shut ? todos.glyphs.closed : todos.glyphs.open} ${phase.name}`;
              return (
                <div key={phase.name} className="flex flex-col">
                  <button
                    className="text-left"
                    onClick={() => flipDrawer(client, phaseKey(phase.name))}
                  >
                    <Prose
                      text={count === "" ? name : `${name} ${count}`}
                      className="text-subtle"
                    />
                  </button>
                  {shut
                    ? null
                    : phase.items.map((item, index) => (
                        <div key={`${index}:${item.content}`} className="flex flex-row pl-2">
                          <span className={color[item.status]}>{`${glyph[item.status]} `}</span>
                          <span className="text-ink">{item.content}</span>
                        </div>
                      ))}
                </div>
              );
            })}
      </Frame>
    </div>
  );
}
