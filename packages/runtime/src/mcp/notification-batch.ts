/** Gathers server notifications that arrive within `ms` of the first one and acts on each method once. */
export function batchNotifications(ms: number, act: (methods: readonly string[]) => void) {
  const queued = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const methods = [...queued];
    queued.clear();
    if (methods.length > 0) act(methods);
  };
  return {
    push(method: string): void {
      queued.add(method);
      if (ms <= 0) flush();
      else timer ??= setTimeout(flush, ms);
    },
    flush,
    /** Drops what has not been acted on; the connection it belonged to is gone. */
    cancel(): void {
      clearTimeout(timer);
      timer = undefined;
      queued.clear();
    },
  };
}
