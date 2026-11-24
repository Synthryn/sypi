import { useClipboard } from "sytui";
import type { ReceiveFiles } from "./intake.ts";

/** Where a dropped file's bytes come from when no terminal is running (unit tests); `undefined` asks the terminal. */
export const receiveSink: { current: ReceiveFiles | undefined } = { current: undefined };

/** Asks the terminal for the file behind a pasted path (Kitty clipboard protocol); `undefined` outside a SyTUI app. */
export function useReceiveFiles(): ReceiveFiles | undefined {
  let clipboard: ReturnType<typeof useClipboard> | undefined;
  try {
    clipboard = useClipboard();
  } catch {
    clipboard = undefined; // no running SyTUI app
  }
  const board = clipboard;
  if (board === undefined) return receiveSink.current;
  return (pasted, maxBytes) =>
    receiveSink.current?.(pasted, maxBytes) ?? board.receivePaste(pasted, { maxBytes });
}
