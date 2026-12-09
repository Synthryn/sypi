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
  /** Runs `show` now, or once the reads owed to tool events have landed. */
  after(show: () => void): void;
} {
  let owed: Promise<void> | undefined;
  return {
    frame(text) {
      const bytes = new TextEncoder().encode(text);
      receive([bytes]);
      const kind = decodeEventEnvelope(bytes)?.event.kind;
      if (kind !== "tool.started" && kind !== "tool.finished") return;
      const mine: Promise<void> = resync().finally(() => {
        if (owed === mine) owed = undefined;
      });
      owed = mine;
    },
    after(show) {
      if (owed === undefined) show();
      else void owed.then(show);
    },
  };
}
