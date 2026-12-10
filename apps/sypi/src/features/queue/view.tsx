import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import {
  buttonLabel,
  rowLine,
  shown,
  stateLabel,
  titleLine,
  type QueueControl,
  type SessionQueueView,
} from "./model.ts";
import { Capped, LESS_ONE_CELL, Rounded } from "../../ui/rounded.tsx";
import { px } from "../../ui/space.ts";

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
  const resume = (
    <Button
      testId="queue-continue"
      label={settings.continueLabel}
      variant="primary"
      size="compact"
      iconOnly={false}
      onPress={() => void control.continue(view.session)}
    />
  );
  const pill = (
    <Capped
      fill="bg-warning-soft"
      radius="rounded-chip"
      pad="px-chip-x"
      capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
      frame="self-start"
      className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}
    >
      <span className="text-warning">{theme.icons.warning}</span>
      <span className="text-ink">{titleLine(settings, view)}</span>
      {resume}
    </Capped>
  );
  return (
    <Rounded
      fill="bg-raised"
      radius="rounded-card"
      pad={padCard}
      cellPad={px(1)}
      className={`flex flex-col ${theme.typography.chrome}`}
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
          <Button
            testId="queue-stop-continue"
            label={settings.stopContinueLabel}
            size="compact"
            iconOnly={false}
            onPress={() => void control.stopContinue()}
          />
        )}
        {narrow && (
          <Button
            testId="queue-toggle"
            label={ui.expanded ? settings.collapseLabel : settings.expandLabel}
            size="compact"
            iconOnly={false}
            onPress={() => control.toggle()}
          />
        )}
      </div>
      {open &&
        view.rows.map((row, index) => (
          <div key={row.id} className={`flex flex-row items-center ${gap}`}>
            <Capped
              fill={row.state === "running" ? "bg-info-soft" : "bg-raised"}
              radius="rounded-chip"
              pad="px-chip-x"
              capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
              frame="shrink-0"
              className={row.state === "running" ? "text-info" : "text-subtle"}
            >
              {stateLabel(settings, row, view.paused)}
            </Capped>
            <span className="text-ink flex-1 min-w-0 truncate">
              {rowLine(settings, row, index, view.paused)}
            </span>
            {row.state === "suspended" && (
              <Button
                testId={`queue-resume-${index}`}
                label={buttonLabel(settings.resumeLabel, index)}
                variant="primary"
                size="compact"
                iconOnly={false}
                onPress={() => void control.resume(row.id)}
              />
            )}
            {row.state === "queued" && (
              <Button
                testId={`queue-edit-${index}`}
                label={buttonLabel(settings.editLabel, index)}
                size="compact"
                iconOnly={false}
                onPress={() => void control.edit(row)}
              />
            )}
            {row.state !== "running" && (
              <Button
                testId={`queue-remove-${index}`}
                label={buttonLabel(settings.removeLabel, index)}
                variant="destructive"
                size="compact"
                iconOnly={false}
                onPress={() => void control.remove(row.id)}
              />
            )}
          </div>
        ))}
      {ui.failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
      )}
    </Rounded>
  );
}
