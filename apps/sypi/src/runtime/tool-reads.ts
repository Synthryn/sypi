import { decodeEventEnvelope } from "../../../../packages/protocol/src/event-decode.ts";

/**
 * A tool call's row is saved with the readback, not carried by event frames. It is read when the
 * call starts or ends, and reply text that follows waits for that read, so no text shows ahead of
 * the card of the call before it.
 */
export function readToolsFirst(
  resync: () => Promise<void>,
  receive: (frames: readonly Uint8Array[]) => void,
): {
  /** An event frame arrived: pass it on, and read at once if it is a tool call's start or end. */
  frame(text: string): void;
  /**
   * Runs `show` now, or once the reads owed to tool events have landed. A `show` that answers `false`
   * needs a read of its own first: it runs again, with `isRead`, once that has landed.
   */
  after(show: (isRead: boolean) => unknown): void;
} {
  let owed: Promise<void> | undefined;
  const read = (): Promise<void> => {
    const mine: Promise<void> = resync().finally(() => {
      if (owed === mine) owed = undefined;
    });
    owed = mine;
    return mine;
  };
  const run = (show: (isRead: boolean) => unknown): void => {
    if (show(false) === false) void read().then(() => show(true));
  };
  return {
    frame(text) {
      const bytes = new TextEncoder().encode(text);
      receive([bytes]);
      const kind = decodeEventEnvelope(bytes)?.event.kind;
      if (kind === "tool.started" || kind === "tool.finished") void read();
    },
    after(show) {
      if (owed === undefined) run(show);
      else void owed.then(() => run(show));
    },
  };
}
