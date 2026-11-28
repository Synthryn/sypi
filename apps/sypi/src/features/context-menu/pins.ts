import { createStore, type Store } from "../../state/store.ts";

/** Pinned message ids by session. Pins live as long as the client does. */
export interface Pins {
  readonly store: Store<Readonly<Record<string, readonly string[]>>>;
  has(sessionId: string, messageId: string): boolean;
  /** Pins an unpinned message and unpins a pinned one; returns whether it is pinned now. */
  toggle(sessionId: string, messageId: string): boolean;
  list(sessionId: string): readonly string[];
}

export function createPins(): Pins {
  const store = createStore<Readonly<Record<string, readonly string[]>>>({});
  const pins: Pins = {
    store,
    has: (sessionId, messageId) => pins.list(sessionId).includes(messageId),
    list: (sessionId) => store.get()[sessionId] ?? [],
    toggle(sessionId, messageId) {
      const had = pins.has(sessionId, messageId);
      store.set((all) => ({
        ...all,
        [sessionId]: had
          ? pins.list(sessionId).filter((id) => id !== messageId)
          : [...pins.list(sessionId), messageId],
      }));
      return !had;
    },
  };
  return pins;
}
