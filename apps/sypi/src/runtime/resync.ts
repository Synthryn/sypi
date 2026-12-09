/**
 * Workspace re-reads and profile selections, which must not overlap: a read begun before a
 * selection would land after it and show the session left, and a selection begun during a read
 * supersedes the peer's reply to it.
 */
export function createResync(read: () => Promise<void>): {
  /** Re-read now; asks again once the read (or selection) in progress is over. Settles when a read begun after this call has ended. */
  resync: () => Promise<void>;
  /** Runs a selection with no read in progress and none started until it ends. */
  exclusive: <T>(selection: () => Promise<T>) => Promise<T>;
} {
  let reading: Promise<void> | undefined;
  let looping: Promise<void> | undefined;
  let selecting = 0;
  let again = false;
  const resync = (): Promise<void> => {
    again = true;
    looping ??= (async () => {
      try {
        // `selecting` is changed by `exclusive` while a read is awaited.
        // eslint-disable-next-line no-unmodified-loop-condition
        while (again && selecting === 0) {
          again = false;
          reading = read();
          await reading;
          reading = undefined;
        }
      } finally {
        looping = undefined;
      }
    })();
    return looping;
  };
  const exclusive = async <T>(selection: () => Promise<T>): Promise<T> => {
    selecting++;
    try {
      await reading;
      return await selection();
    } finally {
      selecting--;
      if (selecting === 0 && again) void resync();
    }
  };
  return { resync, exclusive };
}
