import { useEffect, type ReactElement } from "react";
import { Markdown } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button as KitButton } from "../../ui/button.tsx";
import { SESSION_HANDOFF } from "../handoff/model.ts";
import { SESSION_ACTIONS, type SessionActionId, type SessionCommands } from "./model.ts";
import { sideReceipt } from "./side-receipt.ts";
import { fill } from "../../text/template.ts";
import { Card } from "../../ui/surfaces.tsx";

function useRun(actions: ActionRegistry): (id: SessionActionId) => void {
  return (id) => void actions.run(id);
}

function Button({
  testId,
  label,
  tone,
  onClick,
}: {
  testId: string;
  label: string;
  tone: string;
  onClick: () => void;
}): ReactElement {
  return (
    <KitButton
      testId={testId}
      label={label}
      variant={tone === PRIMARY ? "primary" : "secondary"}
      iconOnly={false}
      onPress={onClick}
    />
  );
}

const PRIMARY = "bg-accent text-on-accent";
const SECONDARY = "bg-raised text-ink";

function MovePanel({ commands, actions }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const move = useStore(commands.ui, (state) => state.move);
  const run = useRun(actions);
  const settings = config.session.cd;
  const { gap } = theme.spacing[config.density];
  const shown = move.phase !== "idle";
  // A button pressed here held the keys; when the panel goes they return to the composer.
  useEffect(() => {
    if (!shown) return undefined;
    return () => {
      if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
    };
  }, [actions, shown]);
  if (!shown) return null;
  if (move.phase === "failed") {
    return (
      <div className={`flex flex-row ${gap} ${theme.typography.chrome}`}>
        <span className="text-danger flex-1">{`${settings.failed}: ${move.reason}`}</span>
        <Button
          testId="session-cd-stay"
          label={settings.cancelLabel}
          tone={SECONDARY}
          onClick={() => run(SESSION_ACTIONS.cdCancel)}
        />
      </div>
    );
  }
  if (move.phase === "moving") {
    return (
      <span className={`${theme.typography.chrome} text-subtle`}>
        {fill(settings.moving, { to: move.to, from: move.from })}
      </span>
    );
  }
  return (
    <Card fill="bg-surface" outline="border-warning" className={theme.typography.chrome}>
      <span className={`${theme.typography.strong} text-warning`}>{settings.title}</span>
      <span className="text-ink">{fill(settings.warning, { from: move.from, to: move.to })}</span>
      <div className={`flex flex-row items-center ${gap}`}>
        <Button
          testId="session-cd-confirm"
          label={settings.confirmLabel}
          tone={PRIMARY}
          onClick={() => run(SESSION_ACTIONS.cdConfirm)}
        />
        <Button
          testId="session-cd-stay"
          label={settings.cancelLabel}
          tone={SECONDARY}
          onClick={() => run(SESSION_ACTIONS.cdCancel)}
        />
      </div>
    </Card>
  );
}

function ClearPanel({ commands, actions }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const clear = useStore(commands.ui, (state) => state.clear);
  const run = useRun(actions);
  const words = config.contextView;
  const { gap } = theme.spacing[config.density];
  const shown = clear.phase !== "idle";
  useEffect(() => {
    if (!shown) return undefined;
    return () => {
      if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
    };
  }, [actions, shown]);
  if (!shown) return null;
  if (clear.phase === "failed") {
    return (
      <div className={`flex flex-row ${gap} ${theme.typography.chrome}`}>
        <span className="text-danger flex-1">{`${words.clearFailed}: ${clear.reason}`}</span>
        <Button
          testId="session-clear-keep"
          label={words.clearCancelLabel}
          tone={SECONDARY}
          onClick={() => run(SESSION_ACTIONS.clearCancel)}
        />
      </div>
    );
  }
  if (clear.phase === "clearing") {
    return <span className={`${theme.typography.chrome} text-subtle`}>{words.clearing}</span>;
  }
  return (
    <Card fill="bg-surface" outline="border-warning" className={theme.typography.chrome}>
      <span className={`${theme.typography.strong} text-warning`}>{words.clearTitle}</span>
      <span className="text-ink">{words.clearWarning}</span>
      <div className={`flex flex-row items-center ${gap}`}>
        <Button
          testId="session-clear-confirm"
          label={words.clearConfirmLabel}
          tone={PRIMARY}
          onClick={() => run(SESSION_ACTIONS.clearConfirm)}
        />
        <Button
          testId="session-clear-keep"
          label={words.clearCancelLabel}
          tone={SECONDARY}
          onClick={() => run(SESSION_ACTIONS.clearCancel)}
        />
      </div>
    </Card>
  );
}

function CompactPanel({ commands, actions }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const compact = useStore(commands.ui, (state) => state.compact);
  const run = useRun(actions);
  const labels = config.session.compact;
  const handoff = config.handoff.compactLabel;
  const { gap } = theme.spacing[config.density];
  switch (compact.phase) {
    case "idle":
      return null;
    case "queued":
    case "autoQueued":
      return (
        <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
          <span className="text-subtle flex-1">
            {compact.phase === "queued"
              ? labels.queued
              : fill(labels.autoQueued, { percent: compact.percent })}
          </span>
          <Button
            testId="session-compact-cancel"
            label={labels.cancel}
            tone={SECONDARY}
            onClick={() => run(SESSION_ACTIONS.compactCancel)}
          />
          <Button
            testId="session-compact-handoff"
            label={handoff}
            tone={SECONDARY}
            onClick={() => void actions.run(SESSION_HANDOFF)}
          />
        </div>
      );
    case "running":
      return <span className={`${theme.typography.chrome} text-accent`}>{labels.running}</span>;
    case "awaiting":
      return (
        <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
          <span className="text-warning flex-1">{labels.awaiting}</span>
          <Button
            testId="session-compact-allow"
            label={labels.allow}
            tone={PRIMARY}
            onClick={() => run(SESSION_ACTIONS.compactAllow)}
          />
          <Button
            testId="session-compact-decline"
            label={labels.decline}
            tone={SECONDARY}
            onClick={() => run(SESSION_ACTIONS.compactDecline)}
          />
          <Button
            testId="session-compact-handoff"
            label={handoff}
            tone={SECONDARY}
            onClick={() => void actions.run(SESSION_HANDOFF)}
          />
        </div>
      );
    case "failed":
      return (
        <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
          <span className="text-danger flex-1">{`${labels.failed}: ${compact.reason}`}</span>
          <Button
            testId="session-compact-handoff"
            label={handoff}
            tone={SECONDARY}
            onClick={() => void actions.run(SESSION_HANDOFF)}
          />
        </div>
      );
  }
}

function SidePanel({ commands, actions }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const side = useStore(commands.ui, (state) => state.side);
  const running = useStore(commands.ui, (state) => state.running);
  const run = useRun(actions);
  const settings = config.session.side;
  const { gap } = theme.spacing[config.density];
  if (side === undefined) return null;
  const lines = side.text.split("\n");
  const shown = lines.slice(0, settings.maxLines).join("\n");
  const cut = lines.length > settings.maxLines;
  const receipt = sideReceipt(side.usage, settings);
  return (
    <Card fill="bg-surface" outline="border-border" className={theme.typography.chrome}>
      <div className="flex flex-row">
        <span className={`${theme.typography.strong} text-accent flex-1`}>{settings.title}</span>
        <span className="text-subtle">{settings.note}</span>
      </div>
      <span className="text-subtle">{side.question}</span>
      {side.phase === "asking" && <span className="text-subtle">{settings.asking}</span>}
      {side.phase === "answered" && (
        <Markdown source={cut ? `${shown}\n\u2026` : shown} streaming={false} />
      )}
      {receipt !== "" && <span className="text-subtle">{receipt}</span>}
      {side.phase === "failed" && (
        <span className="text-danger">{`${settings.failed}: ${side.text}`}</span>
      )}
      {side.phase === "cancelled" && <span className="text-subtle">{settings.cancelled}</span>}
      <div className={`flex flex-row items-center ${gap}`}>
        {side.phase === "asking" && (
          <Button
            testId="session-side-stop"
            label={settings.stop}
            tone={SECONDARY}
            onClick={() => run(SESSION_ACTIONS.sideStop)}
          />
        )}
        {side.phase === "answered" && running && (
          <Button
            testId="session-side-steer"
            label={settings.steer}
            tone={SECONDARY}
            onClick={() => run(SESSION_ACTIONS.sideSteer)}
          />
        )}
        <Button
          testId="session-side-dismiss"
          label={settings.dismiss}
          tone={SECONDARY}
          onClick={() => run(SESSION_ACTIONS.sideDismiss)}
        />
      </div>
    </Card>
  );
}

interface Props {
  readonly commands: SessionCommands;
  readonly actions: ActionRegistry;
}

/** The default `session.dock` slot: the move confirmation, the compaction state and the side thread, each shown only while it has something to say. */
export function SessionDock(props: Props): ReactElement {
  return (
    <div className="flex flex-col">
      <MovePanel {...props} />
      <ClearPanel {...props} />
      <CompactPanel {...props} />
      <SidePanel {...props} />
    </div>
  );
}
