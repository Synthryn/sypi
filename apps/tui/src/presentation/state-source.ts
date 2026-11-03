import { createSourceScheduler, type SytuiAppSource, type SytuiAppSourceOptions } from "sytui";

/**
 * A state holder with a render function: the snapshot, coalesced invalidation, transactions and
 * disposal that SyPi's views and controllers observe. SyPi's views reach the terminal through a
 * React root, so the host never consumes these sources directly.
 */
export function createStateSource<State>(
  options: SytuiAppSourceOptions<State>,
): SytuiAppSource<State> {
  let state = options.initialState;
  let disposed = false;
  const scheduler = createSourceScheduler();
  const source: SytuiAppSource<State> = {
    scheduler,
    getSnapshot: () => state,
    render: (snapshot, context) => options.render(snapshot, context),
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
