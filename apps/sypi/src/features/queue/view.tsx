import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  buttonLabel,
  rowLine,
  shown,
  stateLabel,
  titleLine,
  type QueueControl,
  type SessionQueueView,
} from "./model.ts";

/** Above the composer: the messages waiting for the provider, each removable, and the way to go on. */
export function QueuePanel({
  view: scoped,
  control,
}: {
  readonly view: Store<SessionQueueView>;
  readonly control: QueueControl;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const view = useStore(scoped, (state) => state);
  const ui = useStore(control.ui, (state) => state);
  const settings = config.queue;
  if (!shown(settings, view)) return null;
  const narrow = columns < settings.collapseBelowColumns;
  const open = !narrow || ui.expanded;
  const { gap, padCard } = theme.spacing[config.density];
  const button = `px-2 shrink-0 ${theme.radius.control}`;
  const resume = (
    <button
      className={`${button} bg-accent text-on-accent`}
      onClick={() => void control.continue(view.session)}
    >
      {settings.continueLabel}
    </button>
  );
  const pill = (
    <div
      className={`flex flex-row items-center self-start px-3 border border-warning ${gap} bg-warning-soft ${theme.radius.dialog} ${theme.typography.chrome}`}
    >
      <span className="text-warning">{theme.icons.warning}</span>
      <span className="text-ink">{titleLine(settings, view)}</span>
      {resume}
    </div>
  );
  // A held queue with nothing in it is only the way out: one pill, no card.
  if (view.paused && view.rows.length === 0) {
    return (
      <div className="flex flex-col">
        {pill}
        {ui.failure !== undefined && (
          <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
        )}
      </div>
    );
  }
  return (
    <div
      className={`flex flex-col border border-border bg-surface ${theme.radius.card} ${padCard} ${theme.typography.chrome}`}
    >
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        {view.paused ? (
          pill
        ) : (
          <span className={`flex-1 min-w-0 ${theme.typography.strong} text-ink`}>
            {titleLine(settings, view)}
          </span>
        )}
        {view.rows.some((row) => row.state === "running") && (
          <button
            className={`${button} bg-raised text-ink`}
            onClick={() => void control.stopContinue()}
          >
            {settings.stopContinueLabel}
          </button>
        )}
        {narrow && (
          <button className={`${button} bg-raised text-ink`} onClick={() => control.toggle()}>
            {ui.expanded ? settings.collapseLabel : settings.expandLabel}
          </button>
        )}
      </div>
      {open &&
        view.rows.map((row, index) => (
          <div key={row.id} className={`flex flex-row items-center ${gap}`}>
            <span
              className={`px-2 shrink-0 ${theme.radius.control} ${row.state === "running" ? "bg-info-soft text-info" : "bg-raised text-subtle"}`}
            >
              {stateLabel(settings, row, view.paused)}
            </span>
            <span className="text-ink flex-1 min-w-0 truncate">
              {rowLine(settings, row, index, view.paused)}
            </span>
            {row.state === "suspended" && (
              <button
                className={`${button} bg-accent text-on-accent`}
                onClick={() => void control.resume(row.id)}
              >
                {buttonLabel(settings.resumeLabel, index)}
              </button>
            )}
            {row.state !== "running" && (
              <button
                className={`${button} bg-danger-soft text-ink`}
                onClick={() => void control.remove(row.id)}
              >
                {buttonLabel(settings.removeLabel, index)}
              </button>
            )}
          </div>
        ))}
      {ui.failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
      )}
    </div>
  );
}
