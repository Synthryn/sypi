/** How often a write that closes a turn is tried again while the disk is full. */
const RETRY_MS = 1_000;
const quitting = new WeakSet<object>();

/** SQLite's own text: the journal worker passes on the message alone, not the error code. */
export function isDiskFull(error: unknown): boolean {
  return error instanceof Error && /database or disk is full|ENOSPC/u.test(error.message);
}

/** The runtime of this journal is quitting: a write that waits for space fails now instead. */
export function stopWaitingForSpace(journal: object): void {
  quitting.add(journal);
}

/** The work was stopped but the runtime stays: later turns wait for space again. */
export function resumeWaitingForSpace(journal: object): void {
  quitting.delete(journal);
}

/**
 * Runs a write that closes a turn, and repeats it until the disk has space again. Without this the
 * turn stays open: its session then refuses every later message although space came back.
 */
export async function onceSpaceReturns<T>(
  journal: object,
  write: () => T | Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await write();
    } catch (error) {
      if (!isDiskFull(error) || quitting.has(journal)) throw error;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, RETRY_MS);
    });
  }
}
