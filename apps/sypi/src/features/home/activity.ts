import type { AppStore } from "../../state/app-state.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { joinBlocks } from "../transcript/failure.ts";
import type { LedgerStorage } from "../ledger/book.ts";

/** What the catalogue does not list about a session: where it ran, how many messages, when it last moved. */
interface Activity {
  readonly workspace: string | undefined;
  readonly messages: number;
  /** The first line of its first request; the catalogue lists no title until someone names the session. */
  readonly title: string | undefined;
  /** Milliseconds since the epoch of the latest message this client saw arrive. */
  readonly at: number;
}

export type ActivityBook = Readonly<Record<string, Activity>>;

const KEPT = 200;

function firstRequest(state: ClientState, sessionId: string): string {
  for (const id of state.entities.sessions[sessionId]?.messageIds ?? []) {
    if (state.entities.messages[id]?.role !== "user") continue;
    const line = joinBlocks(state, id)
      .split("\n")
      .find((text) => text.trim() !== "");
    if (line !== undefined) return line.trim();
  }
  return "";
}

export function parseActivity(text: string | undefined): ActivityBook {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
    const book: Record<string, Activity> = {};
    for (const [id, entry] of Object.entries(value)) {
      const { workspace, messages, at, title } = (entry ?? {}) as Record<string, unknown>;
      if (typeof messages !== "number" || typeof at !== "number") continue;
      book[id] = {
        workspace: typeof workspace === "string" ? workspace : undefined,
        messages,
        at,
        title: typeof title === "string" ? title : undefined,
      };
    }
    return book;
  } catch {
    return {};
  }
}

/** The live messages of a session: the ones after the saved history it opened with. */
const liveCount = (messageIds: readonly string[], historyIds: readonly string[] | undefined) =>
  messageIds.length - (historyIds?.length ?? 0);

/**
 * Remembers, per session, when a message last arrived in this client and how many it holds. Saved
 * history loading in does not count as activity. Writes happen only when a message arrives.
 */
export function watchActivity(deps: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly storage: LedgerStorage;
  readonly now: () => number;
  /** Sessions a private run starts are erased with it, so they must not reach this file. */
  readonly isPrivate?: () => boolean;
}): { book(): ActivityBook; stop(): void } {
  let book = parseActivity(deps.storage.read());
  const recorded = new Set(Object.keys(book));
  const seen = new Map<string, number>();
  let initial = true;
  const note = (): void => {
    const state = deps.client.get();
    const id = state.activeSessionId;
    const session = id === undefined ? undefined : state.entities.sessions[id];
    if (id === undefined || session === undefined) return;
    const live = liveCount(session.messageIds, session.historyIds);
    // A session already holding live messages when the dashboard installed is not new activity.
    const before = seen.get(id) ?? (initial ? live : 0);
    seen.set(id, live);
    if (live <= before) return;
    const kept = Object.entries({
      ...book,
      [id]: {
        workspace: deps.app.get().runtime?.workspace,
        messages: Math.max(book[id]?.messages ?? 0, session.messageIds.length),
        at: deps.now(),
        title: firstRequest(state, id) || book[id]?.title,
      },
    })
      .toSorted(([, a], [, b]) => b.at - a.at)
      .slice(0, KEPT);
    book = Object.fromEntries(kept);
    try {
      if (deps.isPrivate?.() !== true) for (const key of Object.keys(book)) recorded.add(key);
      if (!recorded.has(id)) return;
      deps.storage.write(
        JSON.stringify(Object.fromEntries(kept.filter(([key]) => recorded.has(key)))),
      );
    } catch {
      // The dashboard is a convenience: a full disk must not break the conversation.
    }
  };
  note();
  initial = false;
  return { book: () => book, stop: deps.client.subscribe(note) };
}
