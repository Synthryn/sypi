import { rowStart } from "../../ui/long-text.ts";
import type { ReactElement } from "react";
import { maskForDisplay } from "../../redaction.ts";
import { showHidden } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { ClientStore } from "../../state/client-store.ts";
import {
  selectMessage,
  selectSessionUi,
  selectToolCall,
  shallowEqualArray,
} from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chevron, Collapse } from "../../ui/collapse.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { formatElapsed } from "../intent/model.ts";
import { Body } from "./body.tsx";
import { useSpinner } from "./card.tsx";
import { cardKind, parseCall, summarize } from "./model.ts";
import { selectNested } from "./nested-model.ts";

/** One nested call: a compact row (status, name, short argument summary) that opens to its body. */
function NestedRow({
  client,
  toolCallId,
}: {
  readonly client: ClientStore;
  readonly toolCallId: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const metrics = useMetrics();
  const t = config.tools;
  const call = useStore(client, (s) => selectToolCall(s, toolCallId));
  const timing = useStore(client, (s) => s.entities.toolTimings[toolCallId]);
  const sessionId = useStore(
    client,
    (s) => selectMessage(s, call?.messageId ?? "")?.sessionId ?? s.activeSessionId,
  );
  const open = useStore(
    client,
    (s) => sessionId !== undefined && toolCallId in selectSessionUi(s, sessionId).expanded,
  );
  const spinner = useSpinner(
    call?.status === "running" && !config.progress.reduceMotion,
    t.spinnerFrames,
    config.intent.spinnerMs,
  );
  if (call === undefined || sessionId === undefined) return <></>;
  const kind = cardKind(call);
  const parsed = parseCall(call.name, call.input);
  const status =
    call.status === "running"
      ? { glyph: spinner, color: "bg-selected text-primary" }
      : call.status === "done"
        ? { glyph: theme.icons.success, color: "bg-success-soft text-success" }
        : call.status === "unknown"
          ? {
              glyph: theme.icons.warning,
              color: "bg-warning-soft text-warning",
            }
          : { glyph: theme.icons.danger, color: "bg-danger-soft text-danger" };
  const name = t.titles[kind] === "" ? call.name : t.titles[kind];
  const summary = rowStart(
    showHidden(maskForDisplay(summarize(kind, parsed, t.summaryKeys), config)),
  );
  return (
    <div className="flex flex-col w-full">
      <div className={`flex flex-col w-full bg-surface px-2 rounded-block`}>
        <button
          data-testid={`tool-card-${toolCallId}`}
          className="flex flex-col w-full"
          onClick={() => client.toggleExpanded(sessionId, toolCallId)}
        >
          <div
            className={`flex flex-row flex-nowrap items-center w-full gap-2 ${theme.typography.chrome} min-h-[${metrics.touch ? metrics.buttonRows : 1}rem]`}
          >
            <span className={`shrink-0 px-chip-x rounded-chip ${status.color}`}>
              {status.glyph}
            </span>
            <span className={`shrink-0 ${theme.typography.strong} text-ink`}>{name}</span>
            <span className={`flex-1 min-w-0 truncate text-subtle ${theme.typography.mono}`}>
              {summary}
            </span>
            {t.showElapsed && timing !== undefined && (
              <span className="shrink-0 text-subtle">
                {formatElapsed(timing.elapsedMs, config.intent)}
              </span>
            )}
            <Chevron open={open} closed={t.closedGlyph} opened={t.openGlyph} />
          </div>
        </button>
        <Collapse open={open}>
          <Body
            client={client}
            sessionId={sessionId}
            cardId={toolCallId}
            kind={kind}
            call={parsed}
            output={call.output}
            exitCode={call.exitCode}
          />
        </Collapse>
      </div>
      <NestedCalls client={client} toolCallId={toolCallId} />
    </div>
  );
}

/** The calls made inside `toolCallId`, indented under it, each opening on its own; live while they run. */
export function NestedCalls({
  client,
  toolCallId,
}: {
  readonly client: ClientStore;
  readonly toolCallId: string;
}): ReactElement | null {
  const kids = useStore(client, (s) => selectNested(s, toolCallId), shallowEqualArray);
  if (kids.length === 0) return null;
  return (
    <div className="flex flex-col w-full gap-col-1 pt-col-1 pl-4">
      {kids.map((id) => (
        <NestedRow key={id} client={client} toolCallId={id} />
      ))}
    </div>
  );
}
