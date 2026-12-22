import { useEffect } from "react";
import { useClipboard } from "@synthryn/sytui";

/** Where copied text goes when no terminal is running (unit tests); `undefined` uses the terminal's clipboard. */
export const copySink: { current: ((text: string) => void) | undefined } = { current: undefined };

const listeners = new Set<(text: string) => void>();

/** Hears every copy the client makes (a toast says so); the returned function stops listening. */
export const copyObservers = {
  add(listener: (text: string) => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/** Copies text to the terminal's clipboard (OSC 52); a tree outside a SyTUI app copies nowhere. */
export function useCopy(): (text: string) => void {
  let clipboard: ReturnType<typeof useClipboard> | undefined;
  try {
    clipboard = useClipboard();
  } catch {
    clipboard = undefined; // no running SyTUI app
  }
  return (text) => {
    if (copySink.current !== undefined) copySink.current(text);
    else void clipboard?.write(text, { target: "clipboard" });
    for (const listener of listeners) listener(text);
  };
}

/** Hands the terminal's clipboard writer, which only a drawn component can reach, to code outside the tree. */
export function CopyBridge({ sink }: { readonly sink: { current: (text: string) => void } }): null {
  const copy = useCopy();
  useEffect(() => {
    sink.current = copy;
  });
  return null;
}

/** Where a clipboard read is answered in unit tests; `undefined` asks the terminal. */
export const readSink: {
  current: ((target: "clipboard" | "primary") => Promise<ClipboardText>) | undefined;
} = { current: undefined };

export type ClipboardText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

/** Reads text from the terminal's clipboard or primary selection (OSC 5522; the terminal may ask the person). */
export function useClipboardText(): (target: "clipboard" | "primary") => Promise<ClipboardText> {
  let clipboard: ReturnType<typeof useClipboard> | undefined;
  try {
    clipboard = useClipboard();
  } catch {
    clipboard = undefined; // no running SyTUI app
  }
  return async (target) => {
    if (readSink.current !== undefined) return readSink.current(target);
    if (clipboard === undefined) return { ok: false, reason: "no terminal is running" };
    const receipt = await clipboard.read({ mimeTypes: ["text/plain"], target });
    if (!receipt.ok) return { ok: false, reason: receipt.message };
    const item = receipt.items.find(({ mime }) => mime.startsWith("text/"));
    return item === undefined
      ? { ok: false, reason: "it holds no text" }
      : { ok: true, text: new TextDecoder().decode(item.bytes) };
  };
}
