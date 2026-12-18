import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import {
  buttonLabel,
  rowLine,
  stateLabel,
  titleLine,
  type QueueControl,
  type SessionQueueView,
} from "./model.ts";

const ROW_TONE = {
  running: "text-accent",
  suspended: "text-warning",
  queued: "text-subtle",
} as const;

const act = (label: string, run: () => void): ReactElement => (
  <button key={label} className="shrink-0 text-accent" onClick={run}>{`[${label}]`}</button>
);

/** The queue as flat rows above the composer: a bold title, one line per message, `[Verb]` links. */
export function ZenQueue({
  view,
  control,
  open,
}: {
  readonly view: SessionQueueView;
  readonly control: QueueControl;
  readonly open: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const layout = useTranscriptLayout();
  const settings = config.queue;
  const zen = config.ui.mode === "zen";
  // Zen's text edge: the gutter plus two cells in. As padding, not margin, so the centred column keeps its width.
  const edge = zen
    ? { paddingLeft: `${layout.gutter + 2}ch`, paddingRight: `${layout.gutter}ch` }
    : {};
  return (
    // The conversation's column, its text edge: the queue reads as part of it, not of the composer.
    <div
      className={`flex flex-col w-full self-center ${zen ? "" : "pb-row-1 px-col-2"}`}
      style={{ maxWidth: `${layout.columnWidth}ch`, ...edge }}
    >
      <div className="flex flex-row gap-2">
        <span className="font-bold text-ink">{titleLine(settings, view)}</span>
        {view.paused && act(settings.continueLabel, () => void control.continue(view.session))}
        {view.rows.some((row) => row.state === "running") &&
          act(settings.stopContinueLabel, () => void control.stopContinue())}
      </div>
      {open &&
        view.rows.map((row, index) => {
          const label = (template: string) => buttonLabel(template, index, view.rows.length);
          return (
            <div key={row.id} className="flex flex-row">
              {/* The message fills the row; the actions keep their own column at its end. */}
              <div className="flex flex-row flex-1 min-w-0">
                <span
                  className={`shrink-0 whitespace-pre ${view.paused && row.state === "queued" ? ROW_TONE.suspended : ROW_TONE[row.state]}`}
                >
                  {`${index + 1} ${stateLabel(settings, row, view.paused)} `}
                </span>
                <span className="min-w-0 truncate whitespace-pre text-ink">
                  {rowLine(settings, row, index, view.paused)}
                </span>
              </div>
              <div className="flex flex-row justify-end gap-col-2 pl-col-2 w-queue-actions shrink-0">
                {row.state === "suspended" &&
                  act(label(settings.resumeLabel), () => void control.resume(row.id))}
                {row.state === "queued" &&
                  act(label(settings.editLabel), () => void control.edit(row))}
                {row.state !== "running" &&
                  act(label(settings.removeLabel), () => void control.remove(row.id))}
              </div>
            </div>
          );
        })}
      {control.ui.get().failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${control.ui.get().failure ?? ""}`}</span>
      )}
    </div>
  );
}
