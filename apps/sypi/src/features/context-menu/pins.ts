import { createStore, type Store } from "../../state/create-store.ts";

/** A pinned message: what the list shows is kept with it, so it reads the same after a restart. */
interface Pin {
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
  /** Keeps what `read` returned where the next `write` cannot replace it: it was not a pins file. */
  setAside?(): void;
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

/** What a file holds, entries that are not pins dropped; `undefined` when it is not a pins file. */
function parse(text: string): All | undefined {
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    return Object.fromEntries(
      Object.entries(raw).flatMap(([session, list]) => {
        const pins = Array.isArray(list) ? list.filter(isPin) : [];
        return pins.length === 0
          ? []
          : [[session, pins.map((pin) => ({ id: pin.id, role: pin.role, text: pin.text }))]];
      }),
    );
  } catch {
    return undefined;
  }
}

export function createPins(storage?: PinStorage, persist: () => boolean = () => true): Pins {
  const text = storage !== undefined && persist() ? storage.read() : undefined;
  const stored = text === undefined ? {} : parse(text);
  if (stored === undefined) storage?.setAside?.();
  const store = createStore<All>(stored ?? {});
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
