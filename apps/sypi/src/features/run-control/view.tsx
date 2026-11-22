import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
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
  const view = useStore(
    client,
    (state) => selectRunView(state, run.ui.get()),
    (a: RunView, b: RunView) =>
      a.phase === b.phase && a.reason === b.reason && a.continueOffered === b.continueOffered,
  );
  // The user's own requests live in `run.ui`; this re-renders on them through the second store.
  useStore(run.ui, (state) => state);
  const labels = config.runControl;
  const text = {
    idle: "",
    running: labels.stop,
    stopping: labels.stopping,
    stopFailed: `${labels.stopFailed}: ${view.reason ?? ""}`,
    stopped: view.continueOffered
      ? `${labels.stopped}  \u00b7  ${labels.continue}`
      : labels.stopped,
  }[view.phase];
  if (view.phase === "idle" || text === "") return null;
  const tone =
    view.phase === "stopFailed"
      ? "text-danger"
      : view.phase === "running"
        ? "text-subtle"
        : "text-accent";
  const { pad } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row ${pad}`}>
      <span className={`${theme.typography.chrome} ${tone}`}>{text}</span>
    </div>
  );
}
