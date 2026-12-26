import { useCallback, useEffect, useState } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";

/**
 * A line of text under the composer that clears itself after `durationMs`, like a toast; a new one
 * restarts the wait. One that names a `fix` action stays until the person acts.
 */
export function useToastedNotice(
  durationMs: number,
  actions: ActionRegistry,
): readonly [
  string | undefined,
  (notice: string | undefined, fix?: string) => void,
  { readonly label: string; readonly run: () => void } | undefined,
] {
  const [shown, setShown] = useState<{ readonly text?: string; readonly fix?: string }>({});
  const set = useCallback((text: string | undefined, fix?: string) => {
    setShown(text === undefined ? {} : { text, ...(fix === undefined ? {} : { fix }) });
  }, []);
  useEffect(() => {
    if (shown.text === undefined || shown.fix !== undefined) return undefined;
    const timer = setTimeout(() => setShown({}), durationMs);
    return () => clearTimeout(timer);
  }, [shown, durationMs]);
  const { fix } = shown;
  const action = fix === undefined ? undefined : actions.get(fix);
  const offered =
    fix === undefined || action === undefined
      ? undefined
      : {
          label: action.title,
          run: () => {
            set(undefined);
            void actions.run(fix);
          },
        };
  return [shown.text, set, offered];
}
