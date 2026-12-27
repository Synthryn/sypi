import type { ReactElement } from "react";
import { maskForDisplay } from "../../redaction.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { Prose } from "../../text/prose.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, Button, Card, Notice, gapY } from "../../ui/index.ts";
import { formatElapsed } from "../intent/model.ts";
import { Body } from "../tool-cards/body.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { parseCall } from "../tool-cards/model.ts";
import { MessageMarkdown } from "../transcript/code-toolbar.tsx";
import { joinBlocks } from "../transcript/failure.ts";
import type { TimelineEvent } from "./model.ts";
import { iconOf, kindName, titleOf, toneOf } from "./present.ts";

/** What the selected event was: the message, the approval and the change it asked for, or the tool card's own body. */
export function Detail({
  client,
  sessionId,
  event,
  jump,
}: {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly event: TimelineEvent;
  readonly jump: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.replay;
  const ascii = config.appearance.ascii;
  const state = useStore(client, (s) => s);
  const { entities } = state;
  const call = entities.toolCalls[event.toolCallId ?? ""];
  const timing =
    event.tool === undefined ? undefined : entities.toolTimings[event.toolCallId ?? ""];
  const approval = entities.approvals[event.approvalId ?? ""];
  const status =
    approval !== undefined
      ? { pending: t.pending, approved: t.approved, denied: t.denied }[approval.status]
      : call?.status === "running"
        ? t.running
        : "";
  const text = joinBlocks(state, event.messageId);
  const clipped =
    text.length > t.detailChars
      ? `${text.slice(0, t.detailChars)}${ascii ? "..." : "\u2026"}`
      : text;
  const reason = entities.messages[event.messageId]?.failure?.reason ?? "";
  return (
    <div className="flex flex-col gap-2 flex-1 min-w-0 min-h-0 overflow-y-auto px-2">
      <Card compact fill="bg-surface" className={gapY(1)}>
        <div className="flex flex-row flex-wrap items-center gap-2">
          <span className={toneOf(t, event.kind)}>{iconOf(event, theme, config)}</span>
          <span className={`${theme.typography.strong} text-ink`}>{kindName(t, event.kind)}</span>
          {status !== "" && (
            <Badge tone={approval?.status === "denied" ? "danger" : "muted"}>{status}</Badge>
          )}
          {timing !== undefined && (
            <span className="text-subtle">{formatElapsed(timing.elapsedMs, config.intent)}</span>
          )}
          <div className="flex-1" />
          <Button
            label={t.jump}
            variant="secondary"
            size="compact"
            iconOnly={false}
            onPress={jump}
          />
        </div>
        <Prose
          text={titleOf(state, event, config)}
          className={`${theme.typography.strong} text-ink`}
        />
        {call !== undefined && event.tool !== undefined && (
          <Body
            client={client}
            sessionId={sessionId}
            cardId={call.id}
            kind={event.tool}
            call={parseCall(call.name, call.input)}
            output={call.output}
            exitCode={call.exitCode}
          />
        )}
        {approval !== undefined && (
          <div className="flex flex-col gap-1">
            <p className="text-ink break-words">{maskForDisplay(approval.prompt, config)}</p>
            {approval.detail !== undefined && (
              <>
                <p className="text-subtle break-words">
                  <span className={theme.typography.mono}>
                    {maskForDisplay(approval.detail.arguments, config)}
                  </span>
                </p>
                <span className="text-subtle">{approval.detail.scope}</span>
                {approval.detail.diff !== undefined && (
                  <DiffBody diff={approval.detail.diff.patch} />
                )}
              </>
            )}
          </div>
        )}
        {event.kind === "message" && (
          <MessageMarkdown
            client={client}
            text={maskForDisplay(clipped, config)}
            streaming={false}
          />
        )}
        {event.kind === "error" && call === undefined && reason !== "" && (
          <Notice tone="danger">{reason}</Notice>
        )}
      </Card>
    </div>
  );
}
