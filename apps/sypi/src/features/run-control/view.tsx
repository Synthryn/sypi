import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useSlots } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { useShortcut } from "../../ui/shortcut.ts";
import { StopHint, useStopHint } from "./stop-hint.tsx";
import { selectRunView, type RunControl, type RunView } from "./model.ts";

/** The line under the transcript that says what Esc will do and what the runtime has confirmed. */
export function StopLine({
  client,
  run,
}: {
  client: ClientStore;
  run: RunControl;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const slots = useSlots();
  const intentRow = config.intent.enabled && slots.resolve("intent").length > 0;
  const view = useStore(
    client,
    (state) => selectRunView(state, run.ui.get()),
    (a: RunView, b: RunView) =>
      a.phase === b.phase &&
      a.reason === b.reason &&
      a.continueOffered === b.continueOffered &&
      a.confirming === b.confirming,
  );
  // The user's own requests live in `run.ui`; this re-renders on them through the second store.
  useStore(run.ui, (state) => state);
  const labels = config.runControl;
  const stopHint = useStopHint();
  // Without a key the Stop button is what is pressed again.
  const stopKey = useShortcut("run.stop") ?? config.composer.stopLabel;
  const sendKey = useShortcut("session.send") ?? config.composer.sendLabel;
  const text = {
    idle: "",
    running: view.confirming ? fill(labels.confirmStop, { key: stopKey }) : stopHint,
    stopping: labels.stopping,
    stopFailed: `${labels.stopFailed}: ${view.reason ?? ""}`,
    // "Stopped" itself is the reply's footnote; this line only offers the way on.
    stopped: view.continueOffered ? fill(labels.continue, { key: sendKey }) : "",
  }[view.phase];
  // The working line carries the hint while it is shown: one row for both. It does not ask for a second press.
  const hinted = view.phase === "running" && intentRow && !view.confirming;
  if (view.phase === "idle" || text === "" || hinted) return null;
  const tone =
    view.phase === "stopFailed"
      ? "text-danger"
      : view.phase === "running"
        ? "text-subtle"
        : "text-primary";
  const { pad } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row ${pad}`}>
      {view.phase === "running" && !view.confirming ? (
        <StopHint className={`${theme.typography.chrome} ${tone}`} />
      ) : (
        <span className={`${theme.typography.chrome} ${tone}`}>{text}</span>
      )}
    </div>
  );
}
