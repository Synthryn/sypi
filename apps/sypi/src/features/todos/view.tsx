import { testIdKey } from "../../ui/test-id.ts";
import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { useMetrics } from "../../ui/metrics.ts";
import { cardIsShort } from "../../shell/shell-classes.ts";
import { selectApprovalQueue } from "../approvals/model.ts";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { TodoPhase, TodoStatus } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  COLLAPSED,
  currentPhase,
  flipDrawer,
  phaseCollapsed,
  phaseDone,
  phaseKey,
} from "./model.ts";
import { Prose } from "../../text/prose.tsx";
import { useNow } from "../subscription/clock.ts";
import { cleared, clearing, doneClock } from "./done-clock.ts";
import { Button } from "../../ui/button.tsx";
import { Card, FramedCard } from "../../ui/surfaces.tsx";
import { HALF_PAD_Y, px } from "../../ui/space.ts";
import { BOARD_OPEN } from "./board/model.ts";
import { fill } from "../../text/template.ts";

const NONE: readonly TodoPhase[] = [];
const NO_DRAWERS: Readonly<Record<string, true>> = {};

export const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-primary",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

export const selectPhases = (state: ReturnType<ClientStore["get"]>): readonly TodoPhase[] =>
  state.activeSessionId === undefined
    ? NONE
    : (state.entities.activity[state.activeSessionId]?.todos ?? NONE);

export const countTodos = (phases: readonly TodoPhase[]): number =>
  phases.reduce((sum, phase) => sum + phase.items.length, 0);

/**
 * Where the stack is drawn: `bottom` above the composer (one line on a narrow terminal, and where
 * the whole stack would not fit over a waiting permission),
 * `sidebar` as a column of the right sidebar.
 */
export type TodoPlacement = "bottom" | "sidebar" | "minimal";

export function TodoList({
  client,
  placement,
}: {
  readonly client: ClientStore;
  readonly placement: TodoPlacement;
}): ReactElement | null {
  const { theme, config, actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { tight } = useMetrics();
  const phases = useStore(client, selectPhases);
  const asked = useStore(client, (state) => selectApprovalQueue(state).current !== undefined);
  const drawers = useStore(client, (state) =>
    state.activeSessionId === undefined
      ? NO_DRAWERS
      : selectSessionUi(state, state.activeSessionId).drawers,
  );
  const sessionId = useStore(client, (state) => state.activeSessionId);
  const collapsed = COLLAPSED in drawers;
  const { todos, todoBoard } = config;
  const finished = doneClock(client);
  const since = (phase: string, content: string) =>
    sessionId === undefined ? undefined : finished.since(sessionId, phase, content);
  // A finished task waiting to be cleared needs a redraw when its time is up.
  const now = useNow(clearing(phases, todos.clearAfterSeconds, since, Date.now()), 1000);
  const total = countTodos(phases);
  if (!todos.enabled || total === 0) return null;
  const items = phases.flatMap((phase) => phase.items);
  const gone = (phase: TodoPhase, item: TodoPhase["items"][number]): boolean =>
    item.status === "done" &&
    cleared(since(phase.name, item.content), todos.clearAfterSeconds, now);
  const shown = phases.filter(
    (phase) => phase.items.length === 0 || !phase.items.every((item) => gone(phase, item)),
  );
  if (shown.length === 0) return null;
  const current = currentPhase(phases);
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
  // The card's border, heading and the row under it, then each phase and the tasks it shows.
  const stackRows = (): number =>
    collapsed
      ? 4
      : shown.reduce(
          (sum, phase) =>
            sum +
            (phaseCollapsed(phase, phaseKey(phase.name) in drawers, todos, current)
              ? 1
              : 1 + phase.items.filter((item) => !gone(phase, item)).length),
          4,
        );
  // A waiting permission keeps its full size: a stack that would shorten it is one line.
  const summary =
    placement === "minimal" ||
    (placement === "bottom" &&
      (columns < config.layout.todoSummaryBelowColumns ||
        (asked && config.approvals.enabled && cardIsShort(rows - stackRows()))));
  if (summary) {
    const active = items.find((item) => item.status === "in_progress");
    return (
      <div
        className={`flex flex-row gap-2 ${placement === "minimal" ? "" : `px-2 ${tight ? "" : "mb-row-1"}`} ${theme.typography.chrome}`}
      >
        <Prose text={heading} className={`${theme.typography.strong} text-ink shrink-0`} />
        {active !== undefined && (
          <Prose
            text={`${glyph.in_progress} ${active.content}`}
            className={`${color.in_progress} truncate`}
          />
        )}
      </div>
    );
  }
  const stack = (
    <>
      <div className="flex flex-row items-center gap-2">
        <button
          data-testid={"todos-drawer"}
          className="text-left flex-1 min-w-0"
          onClick={() => flipDrawer(client, COLLAPSED)}
        >
          <Prose text={heading} className={`${theme.typography.strong} text-ink`} />
        </button>
        {todoBoard.enabled && (
          <Button
            label={todoBoard.openLabel}
            variant="quiet"
            size="compact"
            iconOnly={false}
            onPress={() => void actions.run(BOARD_OPEN)}
          />
        )}
      </div>
      {collapsed
        ? null
        : shown.map((phase) => {
            const shut = phaseCollapsed(phase, phaseKey(phase.name) in drawers, todos, current);
            const count = fill(todos.phase.count, {
              done: phaseDone(phase),
              total: phase.items.length,
            });
            const name = `${shut ? todos.glyphs.closed : todos.glyphs.open} ${phase.name}`;
            return (
              <div key={phase.name} className="flex flex-col">
                <button
                  data-testid={`todos-phase-${testIdKey(phase.name)}`}
                  className="text-left"
                  onClick={() => flipDrawer(client, phaseKey(phase.name))}
                >
                  <Prose text={count === "" ? name : `${name} ${count}`} className="text-subtle" />
                </button>
                {shut
                  ? null
                  : phase.items
                      .filter((item) => !gone(phase, item))
                      .map((item, index) => (
                        <div key={`${index}:${item.content}`} className="flex flex-row pl-4">
                          <span className={color[item.status]}>{`${glyph[item.status]} `}</span>
                          <span
                            className={
                              item.status === "done" || item.status === "dropped"
                                ? "text-subtle line-through"
                                : "text-ink"
                            }
                          >
                            {item.content}
                          </span>
                        </div>
                      ))}
              </div>
            );
          })}
    </>
  );
  // Above the composer it is framed as the tool and approval cards are, on their edges.
  return placement === "sidebar" ? (
    <div className={`flex flex-col px-1 ${theme.typography.chrome}`}>
      <Card compact>{stack}</Card>
    </div>
  ) : (
    // A row under it keeps what is docked below (a permission) off its edge.
    <FramedCard
      className={`w-full ${tight ? "" : "mb-row-1"} ${px(1)} pixel:px-col-2 ${HALF_PAD_Y} ${theme.typography.chrome}`}
    >
      {stack}
    </FramedCard>
  );
}
