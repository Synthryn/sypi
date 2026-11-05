import {
  createSourceScheduler,
  type SytuiSourceChange,
  type SytuiSourceChangeKind,
  type SytuiSourceCommit,
  type SytuiSourceScheduler,
  type SytuiSourceTransaction,
} from "sytui";

/** A state holder views and controllers observe: snapshot, coalesced invalidation, transactions. */
export interface StateSource<State> {
  /** The source-owned invalidation authority shared by all update paths. */
  readonly scheduler: SytuiSourceScheduler;
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  setState(next: State): void;
  updateState(updater: (current: State) => State): void;
  beginTransaction(): SytuiSourceTransaction;
  transaction<Value>(run: () => Value): Value;
  runTransaction<Value>(run: () => Value): Value;
  batch<Value>(run: () => Value): Value;
  invalidate(change?: SytuiSourceChange | SytuiSourceChangeKind): void;
  flush(): SytuiSourceCommit | null;
  whenIdle(): Promise<void>;
  dispose(): void;
}

/**
 * A state holder: the snapshot, coalesced invalidation, transactions and disposal that SyPi's
 * views and controllers observe. React views subscribe to it; it renders nothing itself.
 */
export function createStateSource<State>(options: {
  readonly initialState: State;
}): StateSource<State> {
  let state = options.initialState;
  let disposed = false;
  const scheduler = createSourceScheduler();
  const source: StateSource<State> = {
    scheduler,
    getSnapshot: () => state,
    subscribe: (listener) => {
      if (disposed) return () => undefined;
      return scheduler.subscribe(() => listener());
    },
    setState: (next) => {
      if (disposed || Object.is(next, state)) return;
      state = next;
      scheduler.invalidate("source");
    },
    updateState: (updater) => {
      if (disposed) return;
      const next = updater(state);
      if (Object.is(next, state)) return;
      state = next;
      scheduler.invalidate("source");
    },
    beginTransaction: () => {
      const previous = state;
      return scheduler.beginTransaction(() => {
        state = previous;
      });
    },
    transaction: (run) => {
      const transaction = source.beginTransaction();
      try {
        const value = run();
        transaction.commit();
        return value;
      } catch (cause) {
        if (transaction.active) transaction.rollback();
        throw cause;
      }
    },
    batch: (run) => source.transaction(run),
    runTransaction: (run) => source.transaction(run),
    invalidate: (change) => scheduler.invalidate(change),
    flush: () => scheduler.flush(),
    whenIdle: () => scheduler.whenIdle(),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
    },
  };
  return source;
}
