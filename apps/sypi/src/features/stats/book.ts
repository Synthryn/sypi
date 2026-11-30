import { createStore, type Store } from "../../state/create-store.ts";
import { emptyLedger, readLedger, type Ledger } from "./ledger.ts";

/** Where the ledger lives between runs. */
export interface LedgerStorage {
  read(): string | undefined;
  write(text: string): void;
  /** Keeps what `read` returned where the next `write` cannot replace it: it was not a ledger. */
  setAside?(): void;
}

/**
 * The ledger in memory with a revision that moves on every change, so views recompute only when
 * something was counted. Writes to disk are coalesced: at most one per `saveDelayMs`.
 */
export interface StatsBook {
  readonly ledger: Ledger;
  readonly revision: Store<number>;
  /** Call after changing `ledger`. */
  commit(): void;
  /** Writes pending changes now. */
  flush(): void;
  dispose(): void;
}

export function createStatsBook(storage: LedgerStorage, saveDelayMs = 1000): StatsBook {
  const text = storage.read();
  const stored = text === undefined ? undefined : readLedger(text);
  if (text !== undefined && stored === undefined) storage.setAside?.();
  const ledger = stored ?? emptyLedger();
  const revision = createStore(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const book: StatsBook = {
    ledger,
    revision,
    commit() {
      revision.set((value) => value + 1);
      timer ??= setTimeout(() => {
        book.flush();
      }, saveDelayMs);
      timer.unref();
    },
    flush() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      storage.write(JSON.stringify(ledger));
    },
    dispose() {
      book.flush();
    },
  };
  return book;
}
