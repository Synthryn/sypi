import { EMPTY_ENTITIES, type Entities, type JobEntity } from "./entities.ts";
import { applyEvents, type UiEvent } from "./events.ts";
import { onFrame, onStreamFrame } from "./frame.ts";
import { withHistory, withoutMessage, type HistoryMessage } from "./history.ts";
import { createStore, type Store } from "./create-store.ts";
import type { ReconnectState } from "../runtime/reconnecting.ts";

interface ScrollAnchor {
  readonly messageId: string;
  /** Rows between the anchor's top edge and the viewport top. */
  readonly offset: number;
}

/** Everything the client remembers about one session that the runtime does not: keyed by session ID. */
export interface SessionUi {
  readonly draft: string;
  /** `undefined` follows the live tail. */
  readonly scrollAnchor: ScrollAnchor | undefined;
  /** Expanded cards by entity ID (tool calls, thinking blocks...). */
  readonly expanded: Readonly<Record<string, true>>;
  /** Rows shown of a long body the user opened further; absent while it shows its first rows. */
  readonly shownRows: Readonly<Record<string, number>>;
  /** Open drawers by name. */
  readonly drawers: Readonly<Record<string, true>>;
  /** The past message of the session being edited in the composer; `undefined` when none is. */
  readonly editing: EditTarget | undefined;
}

/** A past user message put back in the composer: resending forks the session from just before it. */
export interface EditTarget {
  readonly messageId: string;
  /** Its number among the session's user messages, from 1. */
  readonly number: number;
  /** What was in the composer before the edit began; put back on cancel. */
  readonly stash: string;
}

export const EMPTY_SESSION_UI: SessionUi = {
  draft: "",
  scrollAnchor: undefined,
  expanded: {},
  shownRows: {},
  drawers: {},
  editing: undefined,
};

export interface ClientState {
  readonly entities: Entities;
  readonly activeSessionId: string | undefined;
  readonly ui: Readonly<Record<string, SessionUi>>;
  readonly lost?: boolean;
  /** How the window stands that lost its runtime and tries to come back; absent otherwise. */
  readonly reconnect?: ReconnectState | undefined;
  /** Runs known to have ended whose last saved rows (the closing reply, why it failed) are still to be read. */
  readonly unread?: ReadonlySet<string>;
}

export interface ClientStoreOptions {
  /** Milliseconds between flushes of queued events; the shared frame (`onFrame`) by default. */
  readonly frameMs?: number;
  /** Replaces the timer, e.g. to flush on the renderer's own frame signal. Returns a canceller. */
  readonly schedule?: (flush: () => void, streaming: boolean) => () => void;
}

export interface ClientStore extends Store<ClientState> {
  /** Queue runtime events; they are applied together, in order, at the next frame. */
  push(...events: readonly UiEvent[]): void;
  /** Apply queued events now, as one store update. */
  flush(): void;
  /** The entities as they will be once the queued events are applied; nothing is published. */
  pending(): Entities;
  dispose(): void;
  /** Whether the connection to the runtime is gone. */
  setLost(lost: boolean): void;
  /** Names every run that is `unread` now. One no longer named has its rows applied first. */
  setUnread(runIds: readonly string[]): void;
  switchSession(sessionId: string | undefined): void;
  /**
   * Makes `messages` (oldest first) the saved history ahead of the session's live messages,
   * replacing whatever history it held. Live messages and their order are untouched.
   */
  setHistory(sessionId: string, messages: readonly HistoryMessage[]): void;
  /** Takes a message out of the session again, e.g. one shown before the runtime refused it. */
  withdraw(sessionId: string, messageId: string): void;
  /**
   * Takes the runtime's report of the workspace's background jobs, those of sessions this window
   * does not show included. A job first heard of already over is left out unless no window had
   * been told of its ending (`unseen`); one that ended stays as it ended.
   */
  setJobs(jobs: readonly JobEntity[]): void;
  setDraft(sessionId: string, draft: string): void;
  setScrollAnchor(sessionId: string, anchor: ScrollAnchor | undefined): void;
  toggleExpanded(sessionId: string, id: string): void;
  /** Shows `rows` rows of a long body; `undefined` shortens it again. */
  setShownRows(sessionId: string, id: string, rows: number | undefined): void;
  setDrawer(sessionId: string, name: string, open: boolean): void;
  setEditing(sessionId: string, editing: EditTarget | undefined): void;
}

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

export function createClientStore(options: ClientStoreOptions = {}): ClientStore {
  const store = createStore<ClientState>({
    entities: EMPTY_ENTITIES,
    activeSessionId: undefined,
    ui: {},
  });
  const schedule =
    options.schedule ??
    ((flush, streaming) => {
      if (options.frameMs === undefined) return streaming ? onStreamFrame(flush) : onFrame(flush);
      const timer = setTimeout(flush, options.frameMs);
      return () => clearTimeout(timer);
    });
  let queue: UiEvent[] = [];
  let cancel: (() => void) | undefined;
  /** The waiting flush is on the slower stream step: only streamed text is queued. */
  let slow = false;

  /** The queued events folded into the entities so far, so a view never re-applies what it already saw. */
  let projected:
    | { readonly base: Entities; readonly count: number; readonly entities: Entities }
    | undefined;
  const pending = (): Entities => {
    const base = store.get().entities;
    if (queue.length === 0) return base;
    const from = projected?.base === base ? projected : undefined;
    if (from?.count === queue.length) return from.entities;
    const entities = applyEvents(
      from?.entities ?? base,
      from === undefined ? queue : queue.slice(from.count),
    );
    projected = { base, count: queue.length, entities };
    return entities;
  };
  const flush = (): void => {
    cancel = undefined;
    if (queue.length === 0) return;
    const entities = pending();
    queue = [];
    projected = undefined;
    store.set((state) => (entities === state.entities ? state : { ...state, entities }));
  };
  const patchUi = (sessionId: string, change: (ui: SessionUi) => SessionUi): void =>
    store.set((state) => {
      const current = state.ui[sessionId] ?? EMPTY_SESSION_UI;
      const next = change(current);
      return next === current ? state : { ...state, ui: { ...state.ui, [sessionId]: next } };
    });
  const toggle = (
    record: Readonly<Record<string, true>>,
    key: string,
    on: boolean,
  ): Readonly<Record<string, true>> =>
    on === key in record ? record : on ? { ...record, [key]: true } : without(record, key);

  return {
    ...store,
    push(...events) {
      if (events.length === 0) return;
      queue.push(...events);
      // Anything but streamed text is wanted at the next frame.
      const streaming = events.every((event) => event.type === "block.delta");
      if (cancel !== undefined && slow && !streaming) {
        cancel();
        cancel = undefined;
      }
      if (cancel === undefined) {
        slow = streaming;
        cancel = schedule(flush, streaming);
      }
    },
    flush() {
      cancel?.();
      flush();
    },
    pending,
    dispose() {
      cancel?.();
      cancel = undefined;
      queue = [];
      projected = undefined;
    },
    setLost: (lost) =>
      store.set((state) => ((state.lost ?? false) === lost ? state : { ...state, lost })),
    setUnread(runIds) {
      const before = store.get().unread;
      const gone = [...(before ?? [])].some((id) => !runIds.includes(id));
      if (!gone && runIds.length === (before?.size ?? 0)) return;
      if (gone) flush();
      store.set((state) => ({ ...state, unread: new Set(runIds) }));
    },
    switchSession: (sessionId) =>
      store.set((state) =>
        state.activeSessionId === sessionId ? state : { ...state, activeSessionId: sessionId },
      ),
    setHistory: (sessionId, messages) =>
      store.set((state) => {
        const entities = withHistory(state.entities, sessionId, messages);
        return entities === state.entities ? state : { ...state, entities };
      }),
    withdraw(sessionId, messageId) {
      flush();
      store.set((state) => {
        const entities = withoutMessage(state.entities, sessionId, messageId);
        return entities === state.entities ? state : { ...state, entities };
      });
    },
    setJobs(jobs) {
      flush();
      store.set((state) => {
        const next = { ...state.entities.jobs };
        let changed = false;
        for (const job of jobs) {
          const known = next[job.id];
          const skip =
            known === undefined
              ? job.status !== "running" && job.unseen !== true
              : known.status !== "running";
          if (skip) continue;
          if (known?.outputBytes === job.outputBytes && known.status === job.status) continue;
          next[job.id] = job;
          changed = true;
        }
        return changed ? { ...state, entities: { ...state.entities, jobs: next } } : state;
      });
    },
    setDraft: (sessionId, draft) =>
      patchUi(sessionId, (ui) => (ui.draft === draft ? ui : { ...ui, draft })),
    setScrollAnchor: (sessionId, scrollAnchor) =>
      patchUi(sessionId, (ui) =>
        ui.scrollAnchor?.messageId === scrollAnchor?.messageId &&
        ui.scrollAnchor?.offset === scrollAnchor?.offset
          ? ui
          : { ...ui, scrollAnchor },
      ),
    toggleExpanded: (sessionId, id) =>
      patchUi(sessionId, (ui) => ({
        ...ui,
        expanded: toggle(ui.expanded, id, !(id in ui.expanded)),
      })),
    setShownRows: (sessionId, id, rows) =>
      patchUi(sessionId, (ui) => ({
        ...ui,
        shownRows: rows === undefined ? without(ui.shownRows, id) : { ...ui.shownRows, [id]: rows },
      })),
    setEditing: (sessionId, editing) =>
      patchUi(sessionId, (ui) => (ui.editing === editing ? ui : { ...ui, editing })),
    setDrawer: (sessionId, name, open) =>
      patchUi(sessionId, (ui) => {
        const drawers = toggle(ui.drawers, name, open);
        return drawers === ui.drawers ? ui : { ...ui, drawers };
      }),
  };
}
