import { useContext, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { RuntimeControl } from "../../../runtime/control.ts";
import type { ClientStore } from "../../../state/client-store.ts";
import type { Store } from "../../../state/create-store.ts";
import { useStore } from "../../../state/store.ts";
import { Prose } from "../../../text/prose.tsx";
import { useEnvironment } from "../../../theme/context.tsx";
import {
  Badge,
  Card,
  EmptyState,
  Notice,
  Refocus,
  px,
  testIdKey,
  useMetrics,
} from "../../../ui/index.ts";
import { PageShell, type PageKey } from "../../page-shell.tsx";
import { useTicker } from "../../ticker.ts";
import { cleared, clearing, doneClock } from "../done-clock.ts";
import { COLOR_CLASS, selectPhases } from "../view.tsx";
import {
  columnsFor,
  focusedCard,
  formatElapsed,
  moveFocus,
  noteText,
  phaseLine,
  skipText,
  type BoardCard,
  type BoardColumn,
  type BoardPage,
  type Timeline,
} from "./model.ts";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

const MOVES: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  h: [-1, 0],
  ArrowRight: [1, 0],
  l: [1, 0],
  ArrowUp: [0, -1],
  k: [0, -1],
  ArrowDown: [0, 1],
  j: [0, 1],
};

function CardView({
  card,
  focused,
  stacked,
  onPick,
}: {
  readonly card: BoardCard;
  readonly focused: boolean;
  readonly stacked: boolean;
  readonly onPick: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const refocus = useContext(Refocus);
  const ui = config.todoBoard;
  const compact = (ui.density === "auto" ? config.density : ui.density) === "compact" || stacked;
  const elapsed =
    ui.showElapsed && card.elapsedMs !== undefined ? formatElapsed(card.elapsedMs) : undefined;
  const tone = card.status === "done" || card.status === "dropped" ? "text-subtle" : "text-ink";
  return (
    <button
      data-testid={`todos-card-${testIdKey(card.phase)}-${testIdKey(card.content)}`}
      className="flex flex-col w-full text-left"
      onClick={() => {
        onPick();
        refocus();
      }}
    >
      <Card
        compact
        fill={focused ? "bg-selected" : "bg-surface"}
        outline={focused ? "border-primary" : "border-border"}
        className="w-full"
      >
        <div className="flex flex-row gap-2 w-full">
          <span className={`flex-1 min-w-0 ${compact ? "truncate" : "break-words"} ${tone}`}>
            {card.content}
          </span>
          {compact && elapsed !== undefined && (
            <span className="text-subtle shrink-0">{elapsed}</span>
          )}
        </div>
        {!compact && (
          <div className="flex flex-row gap-2 w-full">
            <span className="flex-1 min-w-0 text-subtle">{phaseLine(card, ui.steps)}</span>
            {elapsed !== undefined && <Badge tone="muted">{elapsed}</Badge>}
          </div>
        )}
      </Card>
    </button>
  );
}

function ColumnView({
  column,
  index,
  page,
  stacked,
  pick,
}: {
  readonly column: BoardColumn;
  readonly index: number;
  readonly page: BoardPage;
  readonly stacked: boolean;
  readonly pick: (column: number, row: number) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const { todos, todoBoard: ui } = config;
  const ascii = config.appearance.ascii;
  const colour =
    COLOR_CLASS[
      column.id === "pending"
        ? todos.colors.pending
        : column.id === "in_progress"
          ? todos.colors.inProgress
          : column.id === "done"
            ? todos.colors.done
            : todos.colors.dropped
    ];
  const here = page.column === index;
  const { gap } = theme.spacing[config.density];
  const closedGlyph =
    ascii && !ASCII_ONLY.test(todos.glyphs.closed) ? theme.icons.chevronRight : todos.glyphs.closed;
  const openGlyph =
    ascii && !ASCII_ONLY.test(todos.glyphs.open) ? theme.icons.chevronDown : todos.glyphs.open;
  return (
    <div className={`flex flex-col min-w-0 ${stacked ? "" : "flex-1"} ${gap}`}>
      <button
        data-testid={`todos-column-${testIdKey(column.title)}`}
        className="text-left"
        onClick={() => {
          pick(index, 0);
          refocus();
        }}
      >
        <Prose
          text={`${column.folded ? closedGlyph : openGlyph} ${column.title} ${column.cards.length}`}
          className={`${theme.typography.strong} ${here ? "text-ink" : colour}`}
        />
      </button>
      {column.folded ? null : column.cards.length === 0 ? (
        <span className="text-subtle px-2">{ui.empty}</span>
      ) : (
        column.cards.map((card, row) => (
          <CardView
            key={`${card.phase}:${row}:${card.content}`}
            card={card}
            focused={here && page.row === row}
            stacked={stacked}
            onPick={() => pick(index, row)}
          />
        ))
      )}
    </div>
  );
}

/** The agent's plan as kanban columns; stacked into one list below the configured width. */
export function BoardView({
  page,
  client,
  timeline,
  control,
  now,
}: {
  readonly page: Store<BoardPage>;
  readonly client: ClientStore;
  readonly timeline: Timeline;
  readonly control: RuntimeControl;
  readonly now: () => number;
}): ReactElement {
  const { config } = useEnvironment();
  const { columns: width } = useRenderContext().viewport;
  const { page: pad } = useMetrics();
  const ui = config.todoBoard;
  const state = useStore(page, (s) => s);
  const phases = useStore(client, selectPhases);
  const sessionId = useStore(client, (s) => s.activeSessionId);
  const finished = doneClock(client, now);
  const since = (phase: string, content: string) =>
    sessionId === undefined ? undefined : finished.since(sessionId, phase, content);
  // A finished task waiting to be cleared needs a redraw when its time is up.
  useTicker(clearing(phases, ui.clearDoneSeconds, since, now()), 1000);
  const clock = now();
  const columns = columnsFor(
    phases,
    ui,
    state.fold ?? ui.collapseDone,
    (phase, content) => timeline.elapsed(phase, content, clock),
    (phase, content) => cleared(since(phase, content), ui.clearDoneSeconds, clock),
  );
  const stacked = width < ui.minColumns;
  const close = (): void => page.set((s) => ({ ...s, open: false, note: undefined }));
  const card = focusedCard(columns, state);
  const queue = (text: string, done: string): void => {
    void control.send(text).then((result) =>
      page.set((s) => ({
        ...s,
        note: undefined,
        message: result.ok ? done : undefined,
        error: result.ok ? undefined : result.reason,
      })),
    );
  };
  const onKey = (event: PageKey): boolean => {
    if (state.note !== undefined) {
      if (event.modifiers.length > 0) return false;
      if (event.key === "Escape") {
        page.set((s) => ({ ...s, note: undefined }));
        return true;
      }
      if (event.key === "Enter") {
        const text = state.note.trim();
        if (card !== undefined && text !== "") queue(noteText(card, text), ui.sentNote);
        return true;
      }
      return false;
    }
    if (event.modifiers.length > 0) return false;
    const letter = event.shortcutKey ?? event.key;
    const move = MOVES[letter];
    if (move !== undefined) {
      page.set((s) => ({
        ...s,
        ...moveFocus(columns, s, move[0], move[1]),
        message: undefined,
        error: undefined,
      }));
      return true;
    }
    switch (letter) {
      case "Escape":
        close();
        return true;
      case "c":
        page.set((s) => ({
          ...s,
          fold: !(s.fold ?? ui.collapseDone),
          ...moveFocus(columns, s, 0, -s.row),
        }));
        return true;
      case "n":
        if (card !== undefined)
          page.set((s) => ({ ...s, note: "", message: undefined, error: undefined }));
        return true;
      case "s":
        if (card !== undefined && card.status !== "dropped" && card.status !== "done") {
          queue(skipText(card), ui.sentSkip);
        }
        return true;
      default:
        return false;
    }
  };
  return (
    <PageShell
      title={ui.title}
      hints={state.note === undefined ? ui.hints : ui.noteHints}
      notice={state.error}
      close={{ label: ui.close, run: close }}
      prompt={state.note === undefined ? undefined : ui.notePrompt}
      onKey={onKey}
      {...(state.note === undefined
        ? {}
        : {
            field: {
              value: state.note,
              onChange: (note: string) => page.set((s) => ({ ...s, note })),
            },
          })}
    >
      <div className={`flex flex-col flex-1 min-h-0 overflow-y-auto py-1 ${px(pad)}`}>
        {phases.length === 0 ? (
          <EmptyState icon="todos" title={ui.noPlan} />
        ) : (
          <div className={`flex ${stacked ? "flex-col" : "flex-row"} gap-2`}>
            {columns.map((column, index) => (
              <ColumnView
                key={column.id}
                column={column}
                index={index}
                page={state}
                stacked={stacked}
                pick={(c, r) => page.set((s) => ({ ...s, column: c, row: r }))}
              />
            ))}
          </div>
        )}
        {state.message !== undefined && (
          <div className="pt-1">
            <Notice tone="success">{state.message}</Notice>
          </div>
        )}
      </div>
    </PageShell>
  );
}
