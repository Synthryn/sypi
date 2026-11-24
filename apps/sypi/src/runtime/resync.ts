/**
 * Workspace re-reads and profile selections, which must not overlap: a read begun before a
 * selection would land after it and show the session left, and a selection begun during a read
 * supersedes the peer's reply to it.
 */
export function createResync(read: () => Promise<void>): {
  /** Re-read now; asks again once the read (or selection) in progress is over. */
  resync: () => Promise<void>;
  /** Runs a selection with no read in progress and none started until it ends. */
  exclusive: <T>(selection: () => Promise<T>) => Promise<T>;
} {
  let reading: Promise<void> | undefined;
  let selecting = 0;
  let again = false;
  const resync = async (): Promise<void> => {
    if (reading !== undefined || selecting > 0) {
      again = true;
      return;
    }
    reading = read();
    await reading;
    reading = undefined;
    if (again && selecting === 0) {
      again = false;
      void resync();
    }
  };
  const exclusive = async <T>(selection: () => Promise<T>): Promise<T> => {
    selecting++;
    try {
      await reading;
      return await selection();
    } finally {
      selecting--;
      if (selecting === 0 && again) {
        again = false;
        void resync();
      }
    }
  };
  return { resync, exclusive };
}
