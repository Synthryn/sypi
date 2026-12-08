import type { ReactElement } from "react";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessage, selectSessionUi, selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { formatElapsed } from "../intent/model.ts";
import { useContextTarget } from "../context-menu/target.ts";
import { OriginalButton } from "../originals/card-button.tsx";
import { AgentStrip } from "../subagents/strip.tsx";
import { Body } from "./body.tsx";
import { useSpinner, type ToolCardProps } from "./card.tsx";
import { callHeader } from "./header.ts";
import { kindOf, parseCall } from "./model.ts";
import { pluginNames } from "./plugin-names.ts";

const STATUS_TONE = {
  running: "text-accent",
  done: "text-success",
  unknown: "text-warning",
  failed: "text-danger",
} as const;

/**
 * One line per call: status glyph, tool name, the main argument. The body stays folded until the
 * call is expanded (the same toggle as the full card); a failed call opens, as its reason matters.
 */
function MinimalToolLine({
  client,
  toolCallId,
}: ToolCardProps & { readonly client: ClientStore }): ReactElement {
  const { theme, config } = useEnvironment();
  const t = config.tools;
  const call = useStore(client, (s) => selectToolCall(s, toolCallId));
  const timing = useStore(client, (s) => s.entities.toolTimings[toolCallId]);
  const waiting = useStore(client, (s) =>
    Object.values(s.entities.approvals).some(
      (approval) => approval.status === "pending" && approval.toolCallId === toolCallId,
    ),
  );
  const sessionId = useStore(
    client,
    (s) => selectMessage(s, call?.messageId ?? "")?.sessionId ?? s.activeSessionId,
  );
  const toggled = useStore(
    client,
    (s) => sessionId !== undefined && toolCallId in selectSessionUi(s, sessionId).expanded,
  );
  const names = useStore(pluginNames, (s) => s);
  const target = useContextTarget("tool", { toolCallId });
  const spinner = useSpinner(
    call?.status === "running" && !config.progress.reduceMotion,
    t.spinnerFrames,
    waiting ? config.progress.waitingTickMs : t.spinnerMs,
  );
  if (call === undefined || sessionId === undefined) return <></>;

  const kind = kindOf(call.name);
  const parsed = parseCall(call.name, call.input);
  const failed = call.status === "failed";
  const open = config.chat.toolActivity === "concise" && !failed ? false : failed !== toggled;
  const glyph =
    call.status === "running"
      ? spinner
      : call.status === "done"
        ? theme.icons.success
        : call.status === "unknown"
          ? theme.icons.warning
          : theme.icons.danger;
  const header = callHeader(call, kind, parsed, names, config);
  return (
    <div {...target} className="flex flex-col w-full">
      <button
        data-testid={`tool-card-${toolCallId}`}
        className="flex flex-row flex-nowrap gap-1 w-full"
        onClick={() => client.toggleExpanded(sessionId, toolCallId)}
      >
        <span className={`shrink-0 ${STATUS_TONE[call.status]}`}>{glyph}</span>
        <span className="shrink-0 text-subtle">{header.heading}</span>
        {header.summary !== "" && (
          <span className="flex-1 min-w-0 truncate text-subtle">{header.summary}</span>
        )}
        {header.ranBy !== "" && <span className="shrink-0 text-subtle">{header.ranBy}</span>}
        {t.showElapsed && timing !== undefined && (
          <span className="shrink-0 text-subtle">
            {formatElapsed(timing.elapsedMs, config.intent)}
          </span>
        )}
      </button>
      {(kind === "plugin" || header.packaged) && header.batch !== undefined && (
        <AgentStrip
          callId={toolCallId}
          count={header.batch}
          running={call.status === "running"}
          labels={header.labels}
        />
      )}
      {open && (
        <div className="flex flex-col pl-col-2">
          {waiting && kind === "edit" ? (
            <span className="text-subtle">{config.approvals.waiting}</span>
          ) : (
            <Body
              client={client}
              sessionId={sessionId}
              cardId={toolCallId}
              kind={kind}
              call={parsed}
              output={waiting ? config.approvals.waiting : call.output}
              exitCode={call.exitCode}
              failed={header.failedPackage}
            />
          )}
          {!waiting && call.original !== undefined && (
            <OriginalButton original={call.original} tool={call.name} />
          )}
        </div>
      )}
    </div>
  );
}

/** Every `tool.card.*` slot of the minimal interface draws the one-line form, plugin tools included. */
export function declareMinimalCards(slots: SlotRegistry, client: ClientStore): void {
  slots.declare(
    "tool.card.",
    (props: ToolCardProps) => <MinimalToolLine client={client} toolCallId={props.toolCallId} />,
    "minimal",
  );
}
