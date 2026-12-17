import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { ZenQueue } from "./zen.tsx";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { Badge } from "../../ui/badge.tsx";
import { Button } from "../../ui/button.tsx";
import { useGraphics } from "../../shell/graphics.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { px, py } from "../../ui/space.ts";
import type { Tone } from "../../ui/tone.ts";
import {
  buttonLabel,
  rowLine,
  shown,
  stateLabel,
  titleLine,
  type QueueControl,
  type SessionQueueView,
} from "./model.ts";

function rowTone(state: string, paused: boolean): Tone {
  if (state === "running") return "accent";
  if (state === "suspended" || (state === "queued" && paused)) return "warning";
  return "muted";
}

/** Above the composer: per-session messages waiting for the provider, in a hairline card. */
export function QueuePanel({
  view: scoped,
  control,
}: {
  readonly view: Store<SessionQueueView>;
  readonly control: QueueControl;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const layout = useTranscriptLayout();
  const { page } = useMetrics();
  const graphics = useGraphics();
  const { columns } = useRenderContext().viewport;
  const view = useStore(scoped, (state) => state);
  const ui = useStore(control.ui, (state) => state);
  const settings = config.queue;
  if (!shown(settings, view)) return null;
  const narrow = columns < settings.collapseBelowColumns;
  const open = !narrow || ui.expanded;
  if (config.ui.mode !== "full") return <ZenQueue view={view} control={control} open={open} />;
  const { gap } = theme.spacing[config.density];
  return (
    // The conversation's column, the same edges as the cards and the composer.
    <div
      className={`flex flex-col shrink-0 w-full self-center pb-row-1 ${px(page)}`}
      style={{ maxWidth: `${layout.columnWidth}ch` }}
    >
      <Rounded
        fill="bg-canvas"
        radius="rounded-card"
        {...(graphics ? {} : { outline: "border-hair" })}
        frame={graphics ? "ring-1 ring-hair" : ""}
        pad={`${px(2)} ${py(0)}`}
        cellPad={px(1)}
        className={`flex flex-col ${theme.typography.chrome}`}
      >
        {/* Half a row under the title: the item rows read as its content, as the mockup spaces them. */}
        <div className={`flex flex-row flex-wrap items-center pb-col-1 ${gap}`}>
          {view.paused ? (
            <Badge tone="warning" icon="warning">
              {titleLine(settings, view)}
            </Badge>
          ) : (
            <span className={`flex-1 min-w-0 ${theme.typography.strong} text-ink`}>
              {titleLine(settings, view)}
            </span>
          )}
          {view.paused && <div className="flex-1" />}
          {view.paused && (
            <Button
              testId="queue-continue"
              label={settings.continueLabel}
              variant="quiet"
              size="compact"
              iconOnly={false}
              onPress={() => void control.continue(view.session)}
            />
          )}
          {view.rows.some((row) => row.state === "running") && (
            <Button
              testId="queue-stop-continue"
              label={settings.stopContinueLabel}
              variant="quiet"
              size="compact"
              iconOnly={false}
              onPress={() => void control.stopContinue()}
            />
          )}
          {narrow && (
            <Button
              testId="queue-toggle"
              label={ui.expanded ? settings.collapseLabel : settings.expandLabel}
              variant="quiet"
              size="compact"
              iconOnly={false}
              onPress={() => control.toggle()}
            />
          )}
        </div>
        {open &&
          view.rows.map((row, index) => (
            <div key={row.id} className={`flex flex-row items-center ${gap}`}>
              <span className="w-2 shrink-0 text-right text-subtle">{index + 1}</span>
              <Badge tone={rowTone(row.state, view.paused)}>
                {stateLabel(settings, row, view.paused)}
              </Badge>
              <span className="text-ink flex-1 min-w-0 truncate">
                {rowLine(settings, row, index, view.paused)}
              </span>
              {/* The row buttons sit together (the mockup's half-cell gap); the row's own gap parts them from the text. */}
              <div className="flex flex-row shrink-0 items-center gap-0">
                {row.state === "suspended" && (
                  <Button
                    testId={`queue-resume-${index}`}
                    label={buttonLabel(settings.resumeLabel, index, view.rows.length)}
                    variant="quiet"
                    size="compact"
                    iconOnly={false}
                    onPress={() => void control.resume(row.id)}
                  />
                )}
                {row.state === "queued" && (
                  <Button
                    testId={`queue-edit-${index}`}
                    label={buttonLabel(settings.editLabel, index, view.rows.length)}
                    variant="quiet"
                    size="compact"
                    iconOnly={false}
                    onPress={() => void control.edit(row)}
                  />
                )}
                {row.state !== "running" && (
                  <Button
                    testId={`queue-remove-${index}`}
                    label={buttonLabel(settings.removeLabel, index, view.rows.length)}
                    variant="quiet"
                    size="compact"
                    iconOnly={false}
                    onPress={() => void control.remove(row.id)}
                  />
                )}
              </div>
            </div>
          ))}
        {ui.failure !== undefined && (
          <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
        )}
      </Rounded>
    </div>
  );
}
