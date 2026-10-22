/** Stable snapshots for React subscriptions to caller-owned presentation state. */
export function createPresentationStore() {
  let revision = 0;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => revision,
    subscribe(this: void, listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invalidate(this: void): void {
      revision++;
      for (const listener of listeners) listener();
    },
    dispose(): void {
      listeners.clear();
    },
  };
}
