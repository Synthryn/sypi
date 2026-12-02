import type { TodoBoardConfig } from "../../../config/domains/todo-board.ts";
import type { ClientStore } from "../../../state/client-store.ts";
import type { TodoPhase, TodoStatus } from "../../../state/entities.ts";
import { createStore, type Store } from "../../../state/create-store.ts";
import { fill } from "../../../text/template.ts";

export const BOARD_OPEN = "todos.board.open";

export type ColumnId = TodoStatus;

export interface BoardCard {
  readonly content: string;
  readonly phase: string;
  readonly status: TodoStatus;
  /** Tasks of the card's phase that are done, and all of them: the card's nested steps. */
  readonly stepsDone: number;
  readonly stepsTotal: number;
  /** Minutes the task has been (or was) in progress; undefined when it never was seen running. */
  readonly elapsedMs: number | undefined;
}

export interface BoardColumn {
  readonly id: ColumnId;
  readonly title: string;
  readonly cards: readonly BoardCard[];
  /** Drawn as its heading and count only; its cards cannot be selected. */
  readonly folded: boolean;
}

const cardKey = (phase: string, content: string): string => `${phase}\u0000${content}`;

interface Span {
  readonly start: number;
  readonly end: number | undefined;
}

/**
 * When each task of the active session was first seen running and when it finished. The agent's
 * list carries no times, so they are the client's observation: a task already running when the
 * session was opened counts from then.
 */
export interface Timeline {
  elapsed(phase: string, content: string, now: number): number | undefined;
  dispose(): void;
}

export function createTimeline(client: ClientStore, clock: () => number = Date.now): Timeline {
  const spans = new Map<string, Map<string, Span>>();
  const read = (): void => {
    const { activeSessionId, entities } = client.get();
    if (activeSessionId === undefined) return;
    const phases = entities.activity[activeSessionId]?.todos ?? [];
    let session = spans.get(activeSessionId);
    if (session === undefined) spans.set(activeSessionId, (session = new Map()));
    const now = clock();
    for (const phase of phases) {
      for (const item of phase.items) {
        const key = cardKey(phase.name, item.content);
        const span = session.get(key);
        if (item.status === "in_progress") {
          if (span === undefined || span.end !== undefined)
            session.set(key, { start: now, end: undefined });
        } else if (item.status === "pending") {
          session.delete(key);
        } else if (span !== undefined && span.end === undefined) {
          session.set(key, { start: span.start, end: now });
        }
      }
    }
  };
  read();
  const stop = client.subscribe(read);
  return {
    elapsed(phase, content, now) {
      const id = client.get().activeSessionId;
      const span = id === undefined ? undefined : spans.get(id)?.get(cardKey(phase, content));
      return span === undefined ? undefined : (span.end ?? now) - span.start;
    },
    dispose: stop,
  };
}

/** `<1m`, `4m`, `1h 5m`: minute resolution, so an idle board never needs a tick. */
export function formatElapsed(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const ORDER: readonly ColumnId[] = ["pending", "in_progress", "done", "dropped"];

/** The board's columns for a plan: the dropped column only when the setting shows it. */
export function columnsFor(
  phases: readonly TodoPhase[],
  settings: TodoBoardConfig,
  folded: boolean,
  elapsed: (phase: string, content: string) => number | undefined,
  cleared: (phase: string, content: string) => boolean = () => false,
): BoardColumn[] {
  const titles: Record<ColumnId, string> = {
    pending: settings.pending,
    in_progress: settings.inProgress,
    done: settings.done,
    dropped: settings.dropped,
  };
  const cards = phases.flatMap((phase) => {
    const stepsDone = phase.items.filter((item) => item.status === "done").length;
    return phase.items
      .filter((item) => item.status !== "done" || !cleared(phase.name, item.content))
      .map(
        (item): BoardCard => ({
          content: item.content,
          phase: phase.name,
          status: item.status,
          stepsDone,
          stepsTotal: phase.items.length,
          elapsedMs: elapsed(phase.name, item.content),
        }),
      );
  });
  return ORDER.filter((id) => id !== "dropped" || settings.showDropped).map((id) => ({
    id,
    title: titles[id],
    cards: cards.filter((card) => card.status === id),
    folded: id === "done" && folded,
  }));
}

export interface BoardPage {
  readonly open: boolean;
  readonly column: number;
  readonly row: number;
  /** The note being typed for the focused card; undefined while not typing. */
  readonly note: string | undefined;
  /** The person's own fold of the done column; undefined follows the setting. */
  readonly fold: boolean | undefined;
  readonly message: string | undefined;
  readonly error: string | undefined;
}

export const createBoardPage = (): Store<BoardPage> =>
  createStore<BoardPage>({
    open: false,
    column: 1,
    row: 0,
    note: undefined,
    fold: undefined,
    message: undefined,
    error: undefined,
  });

/** The card under the focus, if the focused column is open and long enough. */
export function focusedCard(
  columns: readonly BoardColumn[],
  page: BoardPage,
): BoardCard | undefined {
  const column = columns[page.column];
  return column === undefined || column.folded ? undefined : column.cards[page.row];
}

/** Moves the focus one step and keeps it on a card where it can. */
export function moveFocus(
  columns: readonly BoardColumn[],
  page: BoardPage,
  dx: number,
  dy: number,
): Pick<BoardPage, "column" | "row"> {
  const column = Math.min(columns.length - 1, Math.max(0, page.column + dx));
  const length = columns[column]?.folded === true ? 0 : (columns[column]?.cards.length ?? 0);
  return { column, row: Math.min(Math.max(0, length - 1), Math.max(0, page.row + dy)) };
}

/** What the agent is asked, as a queued prompt: the board never edits the agent's own list. */
export const noteText = (card: BoardCard, note: string): string =>
  `A note on your todo "${card.content}" (${card.phase}): ${note}`;
export const skipText = (card: BoardCard): string =>
  `Please skip your todo "${card.content}" (${card.phase}): drop it from your list and carry on.`;

export const phaseLine = (card: BoardCard, template: string): string =>
  fill(template, { done: card.stepsDone, total: card.stepsTotal, phase: card.phase });
