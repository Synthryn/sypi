import type { ReactElement } from "react";
import type { ToolKind } from "../../config/domains/tools.ts";
import type { ClientStore } from "../../state/client-store.ts";
import {
  selectMessage,
  selectSessionUi,
  selectToolCall,
  selectWaiting,
} from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { IconId } from "../../theme/tokens.ts";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Chevron, Collapse } from "../../ui/collapse.tsx";
import { OnCardProvider } from "../../ui/ground.ts";
import { Icon } from "../../ui/icon.tsx";
import { hasPicture } from "../images/results.tsx";
import { formatElapsed } from "../intent/model.ts";
import { useContextTarget } from "../context-menu/target.ts";
import { useGraphics } from "../../shell/graphics.tsx";
import { useTicker } from "../ticker.ts";
import { OriginalButton } from "../originals/card-button.tsx";
import { Body } from "./body.tsx";
import { callHeader } from "./header.ts";
import { cardKind, exitCode, filePathOf, parseCall } from "./model.ts";
import { pluginNames } from "./plugin-names.ts";
import { AgentStrip } from "../subagents/strip.tsx";
import { Capped, LESS_ONE_CELL, Rounded } from "../../ui/rounded.tsx";
import { PRESSED_ON_CARD } from "../../ui/surfaces.tsx";

/** Default semantic icon for each tool kind when `tools.icon*` is left empty. */
const KIND_ICON: Readonly<Record<ToolKind, IconId>> = {
  read: "document",
  search: "search",
  edit: "edit",
  write: "note",
  bash: "terminal",
  mcp: "plug",
  web: "globe",
  skill: "command",
  har: "box",
  plugin: "plug",
  wait: "clock",
  ask: "ask",
  other: "tool",
};

/** Pure 7-bit ASCII fallback glyphs per tool kind when ASCII mode is enabled. */
const ASCII_KIND_ICON: Readonly<Record<ToolKind, string>> = {
  read: "#",
  search: "?",
  edit: "~",
  write: "~",
  bash: ">",
  mcp: "+",
  web: "@",
  skill: ":",
  har: "=",
  plugin: "+",
  wait: "@",
  ask: '"',
  other: ">",
};

const DEFAULT_SPINNER =
  "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f";
const ASCII_SPINNER = "|/-\\";

/** Guarantees an ASCII glyph when ASCII appearance mode is enabled. */
export const asciiSafe = (
  ascii: boolean,
  glyph: string,
  fallback: string,
): string =>
  ascii && Array.from(glyph).some((ch) => (ch.codePointAt(0) ?? 0) >= 0x80)
    ? fallback
    : glyph;

/** Kinds whose one-line summary is a command, path or pattern: drawn in the code face. */
const CODE_KINDS: ReadonlySet<ToolKind> = new Set([
  "read",
  "search",
  "edit",
  "write",
  "bash",
  "har",
]);

/** What `tool.card.<kind>` receives from the transcript. */
export interface ToolCardProps {
  readonly toolCallId: string;
}

/** Cycles through `tools.spinnerFrames` while `active`; otherwise rests on the first glyph. */
export function useSpinner(
  active: boolean,
  frames: string,
  ms: number,
): string {
  const tick = useTicker(active, ms);
  const glyphs = Array.from(
    new Intl.Segmenter().segment(frames),
    (part) => part.segment,
  );
  return glyphs[tick % Math.max(1, glyphs.length)] ?? "";
}

interface CardProps extends ToolCardProps {
  readonly client: ClientStore;
  /** Fixed by the slot the card was declared for; the generic family card derives it from the name. */
  readonly kind: ToolKind | undefined;
}

export function ToolCard({
  client,
  toolCallId,
  kind: fixed,
}: CardProps): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const metrics = useMetrics();
  const t = config.tools;
  const call = useStore(client, (s) => selectToolCall(s, toolCallId));
  const timing = useStore(client, (s) => s.entities.toolTimings[toolCallId]);
  // A call whose approval is still in the panel has no outcome yet; saying so beats "outcome unknown".
  const waiting = useStore(client, (s) => selectWaiting(s, { toolCallId }));
  const sessionId = useStore(
    client,
    (s) =>
      selectMessage(s, call?.messageId ?? "")?.sessionId ?? s.activeSessionId,
  );
  const toggled = useStore(
    client,
    (s) =>
      sessionId !== undefined &&
      toolCallId in selectSessionUi(s, sessionId).expanded,
  );
  const names = useStore(pluginNames, (s) => s);
  const graphics = useGraphics();
  const target = useContextTarget("tool", { toolCallId });
  const running = call?.status === "running";
  const ascii = config.appearance.ascii;
  const spinnerFrames =
    ascii && t.spinnerFrames === DEFAULT_SPINNER
      ? ASCII_SPINNER
      : t.spinnerFrames;
  const spinner = useSpinner(
    running && !config.progress.reduceMotion,
    spinnerFrames,
    waiting ? config.progress.waitingTickMs : config.intent.spinnerMs,
  );
  if (call === undefined || sessionId === undefined) return <></>;

  const kind = cardKind(call, fixed);
  const parsed = parseCall(call.name, call.input);
  // A command that ended with a non-zero exit failed, whatever the runtime called the call.
  const exited =
    kind === "bash" ? (call.exitCode ?? exitCode(call.output)) : undefined;
  const failed = call.status === "failed" || (exited ?? 0) !== 0;
  // A card that returned pictures starts open: the pictures are what the call is for.
  const file = filePathOf(kind, parsed);
  const pictured =
    config.images.startOpen &&
    hasPicture(config.images, kind === "read", file, call.output);
  // The runtime sends only "Tool result · <outcome>" for a call whose output it did not keep: no preview to open.
  const bare = call.output.startsWith("Tool result \u00b7 ");
  const startFolded =
    config.chat.toolsOpen === "per-tool"
      ? // A failed call starts open: the reason it failed is what the card is for.
        (t.collapsed[kind] || (kind === "read" && bare)) && !pictured && !failed
      : config.chat.toolsOpen === "collapsed";
  // Concise keeps the header row only, except a failed call, whose reason is what the card is for.
  const open =
    config.chat.toolActivity === "concise" && !failed
      ? false
      : startFolded === toggled;
  const status =
    call.status === "running"
      ? {
          glyph: asciiSafe(ascii, spinner, "*"),
          color: "text-accent",
        }
      : call.status === "done" && (exited ?? 0) === 0
        ? {
            glyph: asciiSafe(ascii, theme.icons.success, "+"),
            color: "text-success",
          }
        : call.status === "unknown"
          ? {
              glyph: asciiSafe(ascii, theme.icons.warning, "!"),
              color: "text-warning",
            }
          : {
              glyph: asciiSafe(ascii, theme.icons.danger, "x"),
              color: "text-danger",
            };
  const { gap, padCard } = theme.spacing[config.density];
  const padX = padCard.replace(/^p-/u, "px-");
  const compactDensity = config.chat.toolDensity === "compact";
  const closedGlyph = ascii && t.closedGlyph === "\u25b8" ? ">" : t.closedGlyph;
  const openGlyph = ascii && t.openGlyph === "\u25be" ? "v" : t.openGlyph;
  const {
    heading,
    summary,
    ranBy,
    batch,
    labels,
    packaged,
    failedPackage,
    stats,
  } = callHeader(call, kind, parsed, names, config);
  const flat = kind === "edit" && !waiting;
  const editorLabel = config.panes.openInEditorLabel;
  const editable =
    file !== "" &&
    editorLabel !== "" &&
    actions.get("panes.nvim.open") !== undefined;
  return (
    <div {...target} className="flex flex-col w-full">
      <Rounded
        fill="bg-canvas"
        radius="rounded-card"
        {...(graphics ? {} : { outline: "border-hair" })}
        frame={graphics ? "ring-1 ring-hair" : ""}
        pad=""
        cellPad=""
        className="flex flex-col w-full"
      >
        <OnCardProvider value>
          <div
            className={`flex flex-row flex-nowrap items-center w-full ${padX} ${compactDensity ? "" : "py-[0.5rem]"} ${gap} ${theme.typography.chrome} min-h-[${metrics.touch ? metrics.buttonRows : 1}rem] data-[hovered]:bg-mist`}
          >
            <button
              data-testid={`tool-card-${toolCallId}`}
              aria-expanded={open}
              className={`flex flex-col flex-1 min-w-0 ${PRESSED_ON_CARD}`}
              onClick={() => client.toggleExpanded(sessionId, toolCallId)}
            >
              <div
                className={`flex flex-row flex-nowrap items-center w-full ${gap}`}
              >
                <Chevron open={open} closed={closedGlyph} opened={openGlyph} />
                {t.icons[kind] !== "" ? (
                  <Capped
                    fill="bg-surface"
                    radius="rounded-chip"
                    pad="px-chip-x"
                    capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
                    frame="shrink-0"
                    className="text-accent"
                  >
                    {asciiSafe(ascii, t.icons[kind], ASCII_KIND_ICON[kind])}
                  </Capped>
                ) : ascii ? (
                  <span aria-hidden="true" className="shrink-0 text-subtle">
                    {ASCII_KIND_ICON[kind]}
                  </span>
                ) : (
                  <Icon name={KIND_ICON[kind]} className="text-subtle" />
                )}
                <span
                  className={`min-w-0 truncate ${summary === "" ? "flex-1" : ""} ${theme.typography.strong} text-ink`}
                >
                  {heading}
                </span>
                {summary !== "" && (
                  <span
                    className={`flex-1 min-w-0 truncate text-subtle ${CODE_KINDS.has(kind) ? theme.typography.mono : ""}`}
                  >
                    {summary}
                  </span>
                )}
              </div>
            </button>
            {!waiting && call.original !== undefined && (
              <OriginalButton original={call.original} tool={call.name} />
            )}
            <button
              className={`flex flex-col shrink-0 ${PRESSED_ON_CARD}`}
              onClick={() => client.toggleExpanded(sessionId, toolCallId)}
            >
              <div className={`flex flex-row flex-nowrap items-center ${gap}`}>
                {stats !== undefined && stats.added > 0 && (
                  <span
                    className={`shrink-0 ${theme.typography.mono} text-success`}
                  >
                    {`+${stats.added}`}
                  </span>
                )}
                {stats !== undefined && stats.removed > 0 && (
                  <span
                    className={`shrink-0 ${theme.typography.mono} text-danger`}
                  >
                    {`-${stats.removed}`}
                  </span>
                )}
                {ranBy !== "" && (
                  <Capped
                    fill="bg-surface"
                    radius="rounded-chip"
                    pad="px-chip-x"
                    capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
                    frame="shrink-0"
                    className="text-subtle"
                  >
                    {ranBy}
                  </Capped>
                )}
                {exited !== undefined && exited !== 0 && (
                  <span className="shrink-0 px-chip-x rounded-chip bg-danger-soft text-danger">
                    {t.exitLabel.replace("{code}", String(exited))}
                  </span>
                )}
                {t.showElapsed && timing !== undefined && (
                  <span className="shrink-0 text-subtle">
                    {formatElapsed(timing.elapsedMs, config.intent)}
                  </span>
                )}
                <span className={`shrink-0 ${status.color}`}>
                  {status.glyph}
                </span>
              </div>
            </button>
          </div>
          {(kind === "plugin" || packaged) && batch !== undefined && (
            <div className={padX}>
              <AgentStrip
                callId={toolCallId}
                count={batch}
                running={running}
                labels={labels}
              />
            </div>
          )}
          <Collapse open={open}>
            <div className="flex flex-col rounded-b-card ring-1 ring-hair">
              <div
                className={`flex flex-col ${compactDensity ? "" : "py-[0.5rem]"} ${flat ? "" : padX}`}
              >
                {waiting && kind === "edit" && (
                  // Nothing to copy or open yet: the change is in the approval panel.
                  <span className="text-subtle">
                    {config.approvals.waiting}
                  </span>
                )}
                {!(waiting && kind === "edit") && (
                  <Body
                    client={client}
                    sessionId={sessionId}
                    cardId={toolCallId}
                    kind={kind}
                    call={parsed}
                    output={waiting ? config.approvals.waiting : call.output}
                    exitCode={call.exitCode}
                    failed={failedPackage}
                  />
                )}
                {editable && !waiting && (
                  <div className="flex flex-row flex-wrap items-center gap-x-2">
                    <Button
                      label={editorLabel}
                      variant="quiet"
                      size="compact"
                      iconOnly={false}
                      onPress={() => void actions.run("panes.nvim.open", file)}
                    />
                  </div>
                )}
              </div>
            </div>
          </Collapse>
        </OnCardProvider>
      </Rounded>
    </div>
  );
}
