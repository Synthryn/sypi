import type { ReactElement } from "react";
import type { ToolKind } from "../../config/domains/tools.ts";
import { maskForDisplay } from "../../redaction.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessage, selectSessionUi, selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Chevron, Collapse } from "../../ui/collapse.tsx";
import { hasPicture } from "../images/results.tsx";
import { formatElapsed } from "../intent/model.ts";
import { useContextTarget } from "../context-menu/target.ts";
import { useTicker } from "../ticker.ts";
import { OriginalButton } from "../originals/card-button.tsx";
import { Body } from "./body.tsx";
import { waitSummary } from "./call-model.ts";
import { filePathOf, kindOf, parseCall, summarize } from "./model.ts";
import { displayNameOf, pluginNames, toolNaming } from "./plugin-names.ts";
import { AgentStrip } from "../subagents/strip.tsx";
import { batchSize, delegatedLabels, pluginText, pluginTitle } from "./plugin-text.ts";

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
export function useSpinner(active: boolean, frames: string, ms: number): string {
  const tick = useTicker(active, ms);
  const glyphs = Array.from(new Intl.Segmenter().segment(frames), (part) => part.segment);
  return glyphs[tick % Math.max(1, glyphs.length)] ?? "";
}

interface CardProps extends ToolCardProps {
  readonly client: ClientStore;
  /** Fixed by the slot the card was declared for; the generic family card derives it from the name. */
  readonly kind: ToolKind | undefined;
}

export function ToolCard({ client, toolCallId, kind: fixed }: CardProps): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const metrics = useMetrics();
  const t = config.tools;
  const call = useStore(client, (s) => selectToolCall(s, toolCallId));
  const timing = useStore(client, (s) => s.entities.toolTimings[toolCallId]);
  // A call whose approval is still in the panel has no outcome yet; saying so beats "outcome unknown".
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
  const running = call?.status === "running";
  const spinner = useSpinner(
    running && !config.progress.reduceMotion,
    t.spinnerFrames,
    waiting ? config.progress.waitingTickMs : t.spinnerMs,
  );
  if (call === undefined || sessionId === undefined) return <></>;

  const kind = fixed ?? kindOf(call.name);
  const parsed = parseCall(call.name, call.input);
  // A card that returned pictures starts open: the pictures are what the call is for.
  const file = filePathOf(kind, parsed);
  const pictured =
    config.images.startOpen && hasPicture(config.images, kind === "read", file, call.output);
  const startFolded =
    config.chat.toolsOpen === "per-tool"
      ? // A failed call starts open: the reason it failed is what the card is for.
        t.collapsed[kind] && !pictured && call.status !== "failed"
      : config.chat.toolsOpen === "collapsed";
  // Concise keeps the header row only, except a failed call, whose reason is what the card is for.
  const open =
    config.chat.toolActivity === "concise" && call.status !== "failed"
      ? false
      : startFolded === toggled;
  const status =
    call.status === "running"
      ? { glyph: spinner, color: "bg-selected text-accent" }
      : call.status === "done"
        ? { glyph: theme.icons.success, color: "bg-success-soft text-success" }
        : call.status === "unknown"
          ? { glyph: theme.icons.warning, color: "bg-warning-soft text-warning" }
          : { glyph: theme.icons.danger, color: "bg-danger-soft text-danger" };
  const { gap, padCard } = theme.spacing[config.density];
  const named = pluginTitle(parsed.text);
  const labels = delegatedLabels(call.output);
  const tool = kind === "other" ? toolNaming(names, call.name) : undefined;
  // A package's parallel call: its progress line, its settled result's headers, or the tasks it was given.
  const tasks =
    tool !== undefined && Array.isArray(parsed.args["tasks"]) ? parsed.args["tasks"].length : 0;
  const batch = batchSize(named.rest) ?? [labels.length, tasks].find((count) => count > 1);
  // The browser package's calls draw as the built-in web card but are named like any other package's tool.
  const titled = kind === "web" ? toolNaming(names, call.name) : tool;
  const heading =
    kind === "plugin" && t.pluginNamed && named.pkg !== ""
      ? displayNameOf(names, named.pkg)
      : titled !== undefined && t.pluginToolTitle !== ""
        ? t.pluginToolTitle.replace("{package}", titled.package).replace("{tool}", titled.tool)
        : t.titles[kind] === ""
          ? call.name
          : t.titles[kind];
  const pluginSummary = (t.pluginNamed ? pluginText(named.rest, t) : pluginText(parsed.text, t))
    .text;
  // A failed package tool says why in one line; its raw id and arguments sit behind a button.
  const failedPackage = tool !== undefined && call.status === "failed";
  const summary = maskForDisplay(
    kind === "wait"
      ? waitSummary(call.output, t)
      : kind === "plugin"
        ? pluginSummary
        : failedPackage
          ? (pluginText(call.output, t)
              .text.split("\n")
              .find((line) => line.trim() !== "") ?? "")
          : summarize(kind, parsed, t.summaryKeys),
    config,
  );
  // The agent of a provider that acts by itself says so on the card of what it did.
  const agent = parsed.args["executedBy"];
  const ranBy = typeof agent === "string" && agent !== "" ? t.ranBy.replace("{agent}", agent) : "";
  const editorLabel = config.panes.openInEditorLabel;
  const editable =
    file !== "" && editorLabel !== "" && actions.get("panes.nvim.open") !== undefined;
  return (
    <div
      {...target}
      className={`flex flex-col w-full bg-raised rounded-block ${config.chat.toolDensity === "compact" ? padCard.replace(/^p-/u, "px-") : padCard}`}
    >
      <button
        data-testid={`tool-card-${toolCallId}`}
        className="flex flex-col w-full"
        onClick={() => client.toggleExpanded(sessionId, toolCallId)}
      >
        <div
          className={`flex flex-row flex-nowrap items-center w-full ${gap} ${theme.typography.chrome} min-h-[${metrics.touch ? metrics.buttonRows : 1}rem]`}
        >
          <Chevron open={open} closed={t.closedGlyph} opened={t.openGlyph} />
          {t.icons[kind] !== "" && (
            <span className={`shrink-0 px-chip-x bg-surface text-accent rounded-chip`}>
              {t.icons[kind]}
            </span>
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
          {ranBy !== "" && (
            <span className={`shrink-0 px-chip-x bg-surface text-subtle rounded-chip`}>
              {ranBy}
            </span>
          )}
          {t.showElapsed && timing !== undefined && (
            <span className="shrink-0 text-subtle">
              {formatElapsed(timing.elapsedMs, config.intent)}
            </span>
          )}
          <span className={`shrink-0 px-chip-x rounded-chip ${status.color}`}>{status.glyph}</span>
        </div>
      </button>
      {(kind === "plugin" || tool !== undefined) && batch !== undefined && (
        <AgentStrip callId={toolCallId} count={batch} running={running} labels={labels} />
      )}
      <Collapse open={open}>
        {waiting &&
          kind === "edit" && (
            // Nothing to copy or open yet: the change is in the approval panel.
            <span className="text-subtle">{config.approvals.waiting}</span>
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
        {((editable && !waiting) || (!waiting && call.original !== undefined)) && (
          <div className="flex flex-row flex-wrap items-center gap-x-2">
            {editable && (
              <Button
                label={editorLabel}
                variant="quiet"
                size="compact"
                iconOnly={false}
                onPress={() => void actions.run("panes.nvim.open", file)}
              />
            )}
            {!waiting && call.original !== undefined && (
              <OriginalButton original={call.original} tool={call.name} />
            )}
          </div>
        )}
      </Collapse>
    </div>
  );
}
