import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

/**
 * What the parts of one message have loaded (a picture file, a drawn diagram), kept so that the
 * message has it in the first frame where it is drawn a second time.
 */
export interface Shelf {
  readonly values: Map<string, unknown>;
  /** The loads that are not over. */
  pending: number;
  /** Called each time the last of them is over and what it brought is mounted. */
  readonly done: () => void;
}

const ShelfContext = createContext<Shelf | undefined>(undefined);
export const ShelfProvider = ShelfContext.Provider;

/** What `load` gives for `key`; `undefined` until it is there, and always without a key. */
export function useLoaded<T>(
  key: string | undefined,
  load: (signal: AbortSignal) => Promise<T>,
): T | undefined {
  const shelf = useContext(ShelfContext);
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly value: T }>();
  const latest = useRef(load);
  const close = useRef<() => void>(undefined);
  // Layout effects: whoever waits for the message knows of its loads once it is mounted.
  useLayoutEffect(() => {
    latest.current = load;
  });
  useLayoutEffect(() => {
    if (key === undefined || shelf?.values.has(key) === true) return undefined;
    const controller = new AbortController();
    if (shelf !== undefined) shelf.pending++;
    const end = (): void => {
      if (close.current !== end) return;
      close.current = undefined;
      if (shelf !== undefined && --shelf.pending === 0) shelf.done();
    };
    close.current = end;
    void (async () => {
      try {
        const value = await latest.current(controller.signal);
        if (controller.signal.aborted) return;
        shelf?.values.set(key, value);
        setLoaded({ key, value });
      } catch (error) {
        end();
        throw error;
      }
    })();
    return () => {
      controller.abort();
      end();
    };
  }, [key, shelf]);
  // Over only once mounted: what was loaded can bring a part that loads something itself.
  useLayoutEffect(() => {
    if (loaded !== undefined && loaded.key === key) close.current?.();
  }, [loaded, key]);
  if (key === undefined) return undefined;
  return loaded?.key === key ? loaded.value : (shelf?.values.get(key) as T | undefined);
}
