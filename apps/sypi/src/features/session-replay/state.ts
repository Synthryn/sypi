import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../session-commands/model.ts";
import { REVEAL_ACTION } from "../transcript/index.ts";
import {
  positionOf,
  timelineOf,
  visibleEvents,
  type EventKind,
  type TimelineEvent,
  type Visible,
} from "./model.ts";

export interface ReplayState {
  readonly open: boolean;
  /** The session shown; it stays the one opened even if the conversation switches meanwhile. */
  readonly sessionId: string | undefined;
  /** The selected event; it survives filtering and new events arriving. */
  readonly selectedId: string | undefined;
  readonly shown: Readonly<Record<EventKind, boolean>>;
  /** The side panel shows the statistics instead of the selected event. */
  readonly stats: boolean;
}

/** The timeline as the page draws it: every event, those whose kind is shown, and where the selection is. */
export interface Frame {
  readonly all: readonly TimelineEvent[];
  readonly visible: Visible;
  readonly at: number;
}

export interface Replay {
  readonly state: Store<ReplayState>;
  /** Opens the page on `sessionId` (the active session without one); refuses a session nobody knows. */
  open(sessionId?: string): ActionResult;
  close(): void;
  frame(): Frame;
  /** Moves the selection by `delta` events among those shown, stopping at the ends. */
  move(delta: number): void;
  /** To the first event of the next (1) or the current, then previous (-1), turn. */
  moveTurn(delta: -1 | 1): void;
  edge(end: "first" | "last"): void;
  select(id: string): void;
  toggleKind(kind: EventKind): void;
  toggleStats(): void;
  /** Closes the page and scrolls the conversation to the selected event. */
  jump(): void;
}

const CLOSED: ReplayState = {
  open: false,
  sessionId: undefined,
  selectedId: undefined,
  shown: { message: true, tool: true, edit: true, approval: true, error: true },
  stats: false,
};

export function createReplay(deps: {
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
  readonly config: Store<SypiConfig>;
}): Replay {
  const { client, actions, config } = deps;
  const state = createStore<ReplayState>(CLOSED);
  const frame = (): Frame => {
    const { sessionId, selectedId, shown } = state.get();
    const all = sessionId === undefined ? [] : timelineOf(client.get().entities, sessionId);
    const visible = visibleEvents(all, shown);
    return { all, visible, at: positionOf(all, visible, shown, selectedId) };
  };
  const selectAt = (at: number): void => {
    const { visible } = frame();
    const event = visible.list[Math.min(Math.max(0, at), visible.list.length - 1)];
    if (event !== undefined) state.set((s) => ({ ...s, selectedId: event.id }));
  };
  return {
    state,
    open(sessionId) {
      const id = sessionId?.trim() || client.get().activeSessionId;
      const { replay } = config.get();
      if (id === undefined || client.get().entities.sessions[id] === undefined) {
        return { ok: false, reason: fill(replay.missing, { id: id ?? "" }) };
      }
      const shown = {
        message: replay.showMessages,
        tool: replay.showTools,
        edit: replay.showEdits,
        approval: replay.showApprovals,
        error: replay.showErrors,
      };
      const list = visibleEvents(timelineOf(client.get().entities, id), shown).list;
      state.set({
        open: true,
        sessionId: id,
        selectedId: list.at(-1)?.id,
        shown,
        stats: replay.startOnStats,
      });
      return { ok: true };
    },
    close: () => state.set(CLOSED),
    frame,
    move: (delta) => selectAt(frame().at + delta),
    moveTurn(delta) {
      const { visible, at } = frame();
      const turn = visible.list[at]?.turn ?? 0;
      const starts = visible.list.flatMap((event, i) =>
        i === 0 || event.turn !== visible.list[i - 1]?.turn ? [i] : [],
      );
      const target =
        delta === 1
          ? starts.find((i) => (visible.list[i]?.turn ?? 0) > turn)
          : starts.findLast((i) => i < at);
      if (target !== undefined) selectAt(target);
    },
    edge: (end) => selectAt(end === "first" ? 0 : Number.MAX_SAFE_INTEGER),
    select: (id) => state.set((s) => ({ ...s, selectedId: id })),
    toggleKind(kind) {
      const before = frame();
      const current = before.visible.list[before.at]?.id ?? state.get().selectedId;
      state.set((s) => ({
        ...s,
        selectedId: current,
        shown: { ...s.shown, [kind]: !s.shown[kind] },
      }));
    },
    toggleStats: () => state.set((s) => ({ ...s, stats: !s.stats })),
    jump() {
      const { visible, at } = frame();
      const event = visible.list[at];
      const { sessionId } = state.get();
      if (event === undefined || sessionId === undefined) return;
      state.set(CLOSED);
      if (client.get().activeSessionId !== sessionId) client.switchSession(sessionId);
      void actions.run(REVEAL_ACTION, event.messageId);
    },
  };
}
