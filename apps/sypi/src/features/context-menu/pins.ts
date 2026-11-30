import { createStore, type Store } from "../../state/create-store.ts";

/** A pinned message: what the list shows is kept with it, so it reads the same after a restart. */
export interface Pin {
  readonly id: string;
  readonly role: "user" | "assistant";
  /** The start of the message, as the list shows it. */
  readonly text: string;
}

type All = Readonly<Record<string, readonly Pin[]>>;

/** Where pins are kept between runs: the text of one file, or nothing yet. */
export interface PinStorage {
  read(): string | undefined;
  write(text: string): void;
}

/** Pins by session. They are written to `storage` on every change while `persist()` holds. */
export interface Pins {
  readonly store: Store<All>;
  has(sessionId: string, messageId: string): boolean;
  /** Pins an unpinned message and unpins a pinned one; returns whether it is pinned now. */
  toggle(sessionId: string, pin: Pin): boolean;
  remove(sessionId: string, messageId: string): void;
  list(sessionId: string): readonly Pin[];
}

const isPin = (value: unknown): value is Pin => {
  const pin = value as Partial<Pin> | null;
  return (
    typeof pin?.id === "string" &&
    typeof pin.text === "string" &&
    (pin.role === "user" || pin.role === "assistant")
  );
};

/** What a file holds; anything that is not a list of pins per session is dropped, never thrown. */
function parse(text: string | undefined): All {
  if (text === undefined) return {};
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).flatMap(([session, list]) => {
        const pins = Array.isArray(list) ? list.filter(isPin) : [];
        return pins.length === 0
          ? []
          : [[session, pins.map((pin) => ({ id: pin.id, role: pin.role, text: pin.text }))]];
      }),
    );
  } catch {
    return {};
  }
}

export function createPins(storage?: PinStorage, persist: () => boolean = () => true): Pins {
  const store = createStore<All>(storage !== undefined && persist() ? parse(storage.read()) : {});
  store.subscribe(() => {
    if (storage === undefined || !persist()) return;
    try {
      storage.write(JSON.stringify(store.get()));
    } catch {
      // A pin that cannot be saved still works for this run.
    }
  });
  const set = (sessionId: string, pins: readonly Pin[]): void =>
    store.set((all) => {
      const rest = Object.entries(all).filter(([id]) => id !== sessionId);
      return Object.fromEntries(pins.length === 0 ? rest : [...rest, [sessionId, pins]]);
    });
  const pins: Pins = {
    store,
    has: (sessionId, messageId) => pins.list(sessionId).some((pin) => pin.id === messageId),
    list: (sessionId) => store.get()[sessionId] ?? [],
    toggle(sessionId, pin) {
      const had = pins.has(sessionId, pin.id);
      if (had) pins.remove(sessionId, pin.id);
      else set(sessionId, [...pins.list(sessionId), pin]);
      return !had;
    },
    remove: (sessionId, messageId) =>
      set(
        sessionId,
        pins.list(sessionId).filter((pin) => pin.id !== messageId),
      ),
  };
  return pins;
}
