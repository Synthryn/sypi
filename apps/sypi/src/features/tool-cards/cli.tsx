import type { ReactElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { ToolCallEntity } from "../../state/entities.ts";
import type { ClientStore } from "../../state/client-store.ts";
import {
  selectMessage,
  selectSessionUi,
  selectToolCall,
  selectWaiting,
} from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { hasPicture } from "../images/results.tsx";
import { formatElapsed } from "../intent/model.ts";
import { useContextTarget } from "../context-menu/target.ts";
import { OriginalButton } from "../originals/card-button.tsx";
import { AgentStrip } from "../subagents/strip.tsx";
import { Body } from "./body.tsx";
import { ToolBox } from "./tool-box.tsx";
import { changeCounts, hasDiff, CliDiff } from "./cli-diff.tsx";
import { ToolMore } from "./tool-more.tsx";
import { asciiSafe, spinnerFramesFor, useSpinner, type ToolCardProps } from "./card.tsx";
import { callHeader } from "./header.ts";
import { cardKind, filePathOf, parseCall, startsFolded } from "./model.ts";
import { pluginNames } from "./plugin-names.ts";

const STATUS_TONE = {
  running: "text-primary",
  done: "text-success",
  unknown: "text-warning",
  failed: "text-danger",
} as const;

/**
 * Whether a call's body shows, by the same Tool cards settings as the full card: a failed call or
 * one that returned pictures opens regardless.
 */
function toolOpenState(
  call: ToolCallEntity,
  toggled: boolean,
  config: SypiConfig,
): { readonly open: boolean; readonly failed: boolean } {
  const kind = cardKind(call);
  const parsed = parseCall(call.name, call.input);
  const pictured =
    config.images.startOpen &&
    hasPicture(config.images, kind === "read", filePathOf(kind, parsed), call.output);
  const failed =
    call.status === "failed" ||
    (kind === "bash" && call.exitCode !== undefined && call.exitCode !== 0);
  const bare = call.output.startsWith("Tool result \u00b7 ");
  const startFolded = startsFolded(config, kind, { bare, pictured, failed });
  return {
    open: config.chat.toolActivity === "concise" && !failed ? false : startFolded === toggled,
    failed,
  };
}

/** Which of the calls are open, in order, for the gaps between a reply's tool lines. */
export function useOpenCalls(client: ClientStore, ids: readonly string[]): readonly boolean[] {
  const { config } = useEnvironment();
  const key = useStore(client, (s) =>
    ids
      .map((id) => {
        const call = selectToolCall(s, id);
        const sessionId = selectMessage(s, call?.messageId ?? "")?.sessionId ?? s.activeSessionId;
        if (call === undefined || sessionId === undefined) return "0";
        const toggled = id in selectSessionUi(s, sessionId).expanded;
        return toolOpenState(call, toggled, config).open ? "1" : "0";
      })
      .join(""),
  );
  return Array.from(key, (c) => c === "1");
}

/**
 * One line per call: status glyph, tool name, the main argument. The body stays folded until the
 * call is expanded (the same toggle as the full card); a failed call opens, as its reason matters.
 */
function CliToolLine({
  client,
  toolCallId,
}: ToolCardProps & { readonly client: ClientStore }): ReactElement {
  const { theme, config } = useEnvironment();
  const t = config.tools;
  const call = useStore(client, (s) => selectToolCall(s, toolCallId));
  const timing = useStore(client, (s) => s.entities.toolTimings[toolCallId]);
  const waiting = useStore(client, (s) => selectWaiting(s, { toolCallId }));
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
  const ascii = config.appearance.ascii;
  const spinner = useSpinner(
    call?.status === "running" && !config.progress.reduceMotion,
    spinnerFramesFor(ascii, t.spinnerFrames),
    waiting ? config.progress.waitingTickMs : config.intent.spinnerMs,
  );
  if (call === undefined || sessionId === undefined) return <></>;

  const kind = cardKind(call);
  const parsed = parseCall(call.name, call.input);
  const file = filePathOf(kind, parsed);
  const { open, failed } = toolOpenState(call, toggled, config);
  const glyph =
    call.status === "running"
      ? asciiSafe(ascii, spinner, "*")
      : asciiSafe(ascii, failed ? "\u2717" : "\u2713", failed ? "x" : "v");
  const header = callHeader(call, kind, parsed, names, config);
  const sep = asciiSafe(ascii, "\u00b7", "-");
  const lines = call.output.trim() === "" ? 0 : call.output.trimEnd().split("\n").length;
  const detail = [
    call.status === "running" || lines === 0
      ? ""
      : kind === "edit" && hasDiff(parsed, call.output)
        ? changeCounts(parsed, call.output)
        : `${lines} ${lines === 1 ? "line" : "lines"}`,
    kind === "bash" && call.exitCode !== undefined && call.exitCode !== 0
      ? `exit ${call.exitCode}`
      : "",
  ].filter((part) => part !== "");
  // Minimal draws the argument in the muted tone and the time and chevron in the faint one.
  const body = "text-subtle";
  const tail = "text-subtle-low";
  const chevron =
    lines === 0 ? "" : open ? asciiSafe(ascii, "\u25be", "v") : asciiSafe(ascii, "\u25b8", ">");
  // The Touch switch adds the full card's More button and makes the line as tall as it.
  const touch = config.ui.touch;
  const line = (
    <button
      data-testid={`tool-card-${toolCallId}`}
      className={`flex flex-row flex-nowrap gap-1 ${touch ? "flex-1 min-w-0 self-stretch items-center" : "w-full"}`}
      onClick={() => client.toggleExpanded(sessionId, toolCallId)}
    >
      <span className={`shrink-0 ${STATUS_TONE[failed ? "failed" : call.status]}`}>{glyph}</span>
      <span className={`shrink-0 text-ink ${theme.typography.strong}`}>{header.heading}</span>
      {/* The argument gives way to a long command; the line count and exit code stay in view. */}
      <div className="flex flex-row flex-1 min-w-0">
        <span className={`shrink min-w-0 truncate whitespace-pre ${body}`}>{header.summary}</span>
        {detail.length > 0 && (
          <span className={`shrink-0 whitespace-pre ${body}`}>
            {`${header.summary === "" ? "" : ` ${sep} `}${detail.join(` ${sep} `)}`}
          </span>
        )}
      </div>
      {header.ranBy !== "" && <span className={`shrink-0 ${tail}`}>{header.ranBy}</span>}
      {t.showElapsed && timing !== undefined && (
        <span className={`shrink-0 whitespace-pre ${tail}`}>
          {`${sep} ${formatElapsed(timing.elapsedMs, config.intent)}`}
        </span>
      )}
      {chevron !== "" && <span className={`shrink-0 ${tail}`}>{` ${chevron}`}</span>}
    </button>
  );
  return (
    <div {...target} className={`flex flex-col w-full ${open && lines > 0 ? "bg-raised" : ""}`}>
      {touch ? (
        <div className="flex flex-row flex-nowrap items-center gap-1 w-full">
          {line}
          <ToolMore target={target} toolCallId={toolCallId} />
        </div>
      ) : (
        line
      )}
      {(kind === "plugin" || header.packaged) && header.batch !== undefined && (
        <AgentStrip
          callId={toolCallId}
          count={header.batch}
          running={call.status === "running"}
          labels={header.labels}
          tasks={header.tasks}
        />
      )}
      {open && (
        <div className="flex flex-col">
          {waiting && kind === "edit" ? (
            <span className="pl-col-2 text-subtle">{config.approvals.waiting}</span>
          ) : kind === "edit" && hasDiff(parsed, call.output) ? (
            <CliDiff call={parsed} path={file} output={call.output} />
          ) : (
            <ToolBox box={t.box === "tint" ? "none" : t.box} ascii={ascii} indent>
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
            </ToolBox>
          )}
          {!waiting && call.original !== undefined && (
            <div className="self-start">
              <OriginalButton original={call.original} tool={call.name} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Minimal draws every `tool.card.*` as the one-line form (plugin tools included), its opened body on a raised band. */
export function declareCliCards(slots: SlotRegistry, client: ClientStore): void {
  slots.declare(
    "tool.card.",
    (props: ToolCardProps) => <CliToolLine client={client} toolCallId={props.toolCallId} />,
    "minimal",
  );
}
