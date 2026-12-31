import { useEffect, type ReactElement } from "react";
import { createStore } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { useShortcut } from "../../ui/shortcut.ts";

/** `runControl.stop` with the key that stops the run; empty when it names one and none is bound. */
export function useStopHint(): string {
  const { stop } = useEnvironment().config.runControl;
  const key = useShortcut("run.stop");
  return key === undefined && stop.includes("{key}") ? "" : fill(stop, { key: key ?? "" });
}

/** How many lines above the message box say what stops the run: a low or narrow window has none. */
export const stopHintsDrawn = createStore(0);

/** The words of a line that says what stops the run. */
export function StopHint({ className }: { readonly className: string }): ReactElement | null {
  const hint = useStopHint();
  const drawn = hint !== "";
  useEffect(() => {
    if (!drawn) return undefined;
    stopHintsDrawn.set((count) => count + 1);
    return () => stopHintsDrawn.set((count) => count - 1);
  }, [drawn]);
  return drawn ? <span className={className}>{hint}</span> : null;
}
