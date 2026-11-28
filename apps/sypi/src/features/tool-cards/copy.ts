import { useClipboard } from "sytui";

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
