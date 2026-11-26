import type { ReactElement } from "react";
import { defaultCatalog } from "../../actions/defaults.ts";
import type { ApprovalChoice } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  APPROVAL_ACTIONS,
  CHOICES,
  sameQueue,
  selectApprovalQueue,
  withCount,
  type Approvals,
} from "./model.ts";
import { maskForDisplay } from "../../redaction.ts";
import { Button, Chip, type ButtonKind } from "../ui.tsx";

/** The panel above the composer: the oldest waiting approval, what it asks for, and the answers. */
export function ApprovalDock({
  client,
  approvals,
}: {
  readonly client: ClientStore;
  readonly approvals: Approvals;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const { current, queued } = useStore(client, selectApprovalQueue, sameQueue);
  const ui = useStore(approvals.ui, (state) => state);
  const settings = config.approvals;
  if (!settings.enabled || current === undefined) return null;

  const { gap } = theme.spacing[config.density];
  const chords = new Map(defaultCatalog(config).actions.map((action) => [action.id, action.keys]));
  const label: Record<ApprovalChoice, string> = {
    once: settings.once,
    session: settings.session,
    always: settings.always,
    deny: settings.deny,
  };
  const detail = current.detail;
  const lines =
    detail === undefined || !settings.showArguments
      ? []
      : maskForDisplay(detail.arguments, config).split("\n");
  const shown = lines.slice(0, settings.maxArgumentLines);
  const hidden = lines.length - shown.length;
  const failure = ui.failure?.approvalId === current.id ? ui.failure.reason : undefined;
  const sending = ui.sending === current.id;
  // A session grant names an exact request; a file edit has no such scope.
  const choices = CHOICES.filter(([choice]) => choice !== "session" || detail?.session === true);

  const kinds: Readonly<Record<ApprovalChoice, ButtonKind>> = {
    once: "primary",
    session: "secondary",
    always: "secondary",
    deny: "danger",
  };
  return (
    <div className="flex flex-col px-1">
      <div
        className={`flex flex-col border border-warning bg-surface px-3 py-1 ${theme.radius.card} ${theme.typography.body}`}
      >
        <div className={`flex flex-row items-center ${gap}`}>
          <Chip tone="warning">{settings.title}</Chip>
          <span className={`${theme.typography.strong} text-ink flex-1`}>
            {detail?.tool ?? current.prompt}
          </span>
          {queued > 0 && <Chip>{withCount(settings.queue, queued)}</Chip>}
        </div>
        {detail !== undefined && (
          <span className="text-subtle">{`${settings.scopeLabel}: ${detail.scope}`}</span>
        )}
        {shown.length > 0 && (
          <div className={`flex flex-col px-2 bg-canvas ${theme.radius.control}`}>
            {shown.map((line, index) => (
              <span key={index} className={`${theme.typography.mono} text-ink`}>
                {line}
              </span>
            ))}
          </div>
        )}
        {hidden > 0 && <span className="text-subtle">{withCount(settings.overflow, hidden)}</span>}
        <div className={`flex flex-row flex-wrap items-center pt-1 ${gap}`}>
          {choices.map(([choice]) => {
            const chord = chords.get(APPROVAL_ACTIONS[choice])?.[0];
            return (
              <Button
                key={choice}
                kind={kinds[choice]}
                onClick={() => void approvals.decide(current.id, choice)}
              >
                {settings.showKeys && chord !== undefined
                  ? `${label[choice]} (${chord})`
                  : label[choice]}
              </Button>
            );
          })}
        </div>
        {(detail?.patterns ?? [])
          .filter((pattern) => pattern.mode !== "exact")
          .map((pattern) => (
            <div key={pattern.id} className="flex flex-col">
              <span className="text-subtle">{`${settings.scopeLabel}: ${pattern.scope}`}</span>
              <span className={pattern.highRisk ? "text-warning" : "text-subtle"}>
                {pattern.risk}
              </span>
              <div className={`flex flex-row ${gap}`}>
                <Button onClick={() => void approvals.decide(current.id, "always", pattern.id)}>
                  {pattern.mode === "positions" ? settings.alwaysPositions : settings.alwaysProgram}
                </Button>
              </div>
            </div>
          ))}
        {sending && <span className="text-subtle">{settings.sending}</span>}
        {failure !== undefined && (
          <span className="text-danger">{`${settings.failed}: ${failure}`}</span>
        )}
      </div>
    </div>
  );
}
