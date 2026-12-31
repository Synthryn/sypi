import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { useShortcut } from "../../ui/shortcut.ts";

/** `runControl.stop` with the key that stops the run; empty when it names one and none is bound. */
export function useStopHint(): string {
  const { stop } = useEnvironment().config.runControl;
  const key = useShortcut("run.stop");
  return key === undefined && stop.includes("{key}") ? "" : fill(stop, { key: key ?? "" });
}
