import { useClipboard } from "@synthryn/sytui";
import type { ReceiveFiles } from "./intake.ts";

/** Where a dropped file's bytes come from when no terminal is running (unit tests); `undefined` asks the terminal. */
export const receiveSink: { current: ReceiveFiles | undefined } = { current: undefined };

/** Asks the terminal for the file behind a pasted path (Kitty clipboard protocol); `undefined` outside a SyTUI app. */
export function useReceiveFiles(): ReceiveFiles | undefined {
  // The package does not export the clipboard's type by name.
  let board: ReturnType<typeof useClipboard> | undefined;
  try {
    board = useClipboard();
  } catch {
    // No running SyTUI app.
  }
  if (board === undefined) return receiveSink.current;
  return (pasted, maxBytes) =>
    receiveSink.current?.(pasted, maxBytes) ?? board.receivePaste(pasted, { maxBytes });
}
