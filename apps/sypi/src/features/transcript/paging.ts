import type { HistoryConfig } from "../../config/domains/history.ts";
import type { HistoryControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { HistoryMessage } from "../../state/history.ts";
import { createHistoryWindow, type HistoryWindow } from "./history.ts";

export const GAP_ID = "history:gap";
const NOTE_ID = "history:note";

/** Where in the list of messages the reader is, as the feed reports it. */
export interface Range {
  readonly first: number;
  readonly last: number;
}

export interface HistoryPaging {
  /** The reader moved: loads the next page when it is within the trigger distance of an edge. */
  onRange(ids: readonly string[], range: Range): void;
  older(): Promise<void>;
  newer(): Promise<void>;
  /** Drops the request in flight, e.g. because the reader went back to the live end. */
  cancel(): void;
  dispose(): void;
}

interface Held {
  readonly window: HistoryWindow;
  note: "start" | "unavailable" | undefined;
}

/**
 * Loads saved history around the live transcript of the active session as the reader scrolls, and
 * keeps only a few pages' text. A page that arrives after the session, the profile or the connection
 * changed, after Live, or after disposal is dropped; the reader's position is the feed's to keep.
 */
export function createHistoryPaging(deps: {
  readonly client: ClientStore;
  readonly control: () => HistoryControl | undefined;
  readonly config: () => HistoryConfig;
}): HistoryPaging {
  const { client } = deps;
  const held = new Map<string, Held>();
  let ticket = 0;
  let pending = false;
  let disposed = false;

  const render = (sessionId: string, state: Held): void => {
    const words = deps.config();
    const view = state.window.view();
    const note: HistoryMessage[] =
      state.note === undefined
        ? []
        : [
            {
              id: NOTE_ID,
              role: "system",
              text: state.note === "start" ? words.start : words.unavailable,
            },
          ];
    client.setHistory(sessionId, [
      ...note,
      ...view.entries,
      ...(view.gap ? [{ id: GAP_ID, role: "system" as const, text: words.gap }] : []),
    ]);
  };

  /** `auto`: the reader's scrolling asked, so a failed read is not repeated until they ask in words. */
  async function load(direction: "older" | "newer", auto = false): Promise<void> {
    const sessionId = client.get().activeSessionId;
    const control = deps.control();
    if (disposed || pending || sessionId === undefined) return;
    const owner = control?.owner();
    if (control === undefined || owner === undefined) return;
    const key = `${sessionId}\0${owner}`;
    const state = held.get(key) ?? {
      window: createHistoryWindow(() => deps.config().maxPages),
      note: undefined,
    };
    held.set(key, state);
    if (auto && state.note === "unavailable") return;
    const request = state.window.request(direction);
    if (request === null) {
      if (direction === "older" && state.note !== "start") {
        state.note = "start";
        render(sessionId, state);
      }
      return;
    }
    const mine = ++ticket;
    pending = true;
    const current = (): boolean =>
      !disposed &&
      mine === ticket &&
      client.get().activeSessionId === sessionId &&
      control.owner() === owner;
    try {
      const page = await control.page(request.cursor, deps.config().pageSize);
      if (!current()) return;
      state.window.accept(request.index, page);
      state.note = undefined;
    } catch {
      if (!current()) return;
      state.note = "unavailable";
    } finally {
      if (mine === ticket) pending = false;
    }
    render(sessionId, state);
    const atStart = state.window.view().atStart;
    if (atStart && state.note === undefined) {
      state.note = "start";
      render(sessionId, state);
    }
  }

  return {
    onRange(ids, range) {
      const near = deps.config().trigger;
      if (range.first <= near) void load("older", true);
      const gap = ids.indexOf(GAP_ID);
      if (gap >= 0 && range.last + near >= gap) void load("newer", true);
    },
    older: () => load("older"),
    newer: () => load("newer"),
    cancel() {
      ticket++;
      pending = false;
    },
    dispose() {
      disposed = true;
      held.clear();
    },
  };
}
