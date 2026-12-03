import type { ReactElement } from "react";
import type { ContextBlock } from "../../../../../packages/protocol/src/session-catalog.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Card, Chip } from "../../ui/surfaces.tsx";
import { fill } from "../../text/template.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import type { ContextViewer } from "./model.ts";
import { PrunePanel } from "./prune-panel.tsx";
import type { Pruner } from "./prune.ts";

const KIND_LABEL = {
  user: "kindUser",
  assistant: "kindAssistant",
  "tool-result": "kindToolResult",
  attachments: "kindAttachments",
  summary: "kindSummary",
} as const;

function BlockRow({
  viewer,
  block,
  first,
  confirming,
}: {
  readonly viewer: ContextViewer;
  readonly block: ContextBlock;
  /** The first block of its turn carries the turn's drop button. */
  readonly first: boolean;
  readonly confirming: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const words = config.contextView;
  const { gap } = theme.spacing[config.density];
  return (
    <Card compact={config.density === "compact"}>
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        <Chip tone={block.dropped ? "neutral" : "info"} text={words[KIND_LABEL[block.kind]]} />
        <span className={`flex-1 min-w-0 truncate ${block.dropped ? "text-subtle" : "text-ink"}`}>
          {block.label === "" ? "\u2014" : block.label}
        </span>
        {block.dropped && <Chip tone="warning" text={words.droppedMark} />}
        <span className="text-subtle">{fill(words.tokens, { tokens: block.tokens })}</span>
      </div>
      {first && block.droppable && !block.dropped && (
        <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
          {confirming ? (
            <>
              <span className="text-warning break-words flex-1">{words.dropQuestion}</span>
              <Button
                testId={`context-drop-confirm-${block.turn}`}
                size="compact"
                variant="destructive"
                label={words.dropConfirmLabel}
                onPress={() => void viewer.confirmDrop()}
              />
              <Button
                testId={`context-drop-keep-${block.turn}`}
                size="compact"
                label={words.dropKeepLabel}
                onPress={() => viewer.cancelDrop()}
              />
            </>
          ) : (
            <Button
              testId={`context-drop-${block.turn}`}
              size="compact"
              variant="destructive"
              iconOnly={false}
              label={words.dropLabel}
              onPress={() => void viewer.requestDrop(block.turn)}
            />
          )}
        </div>
      )}
    </Card>
  );
}

/** The `/context` sheet: what the next request carries, block by block, with estimated sizes. */
export function ContextViewerSheet({
  viewer,
  pruner,
}: {
  readonly viewer: ContextViewer;
  readonly pruner?: Pruner;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const words = config.contextView;
  const state = useStore(viewer.state, (s) => s);
  if (!state.open) return null;
  const { gap } = theme.spacing[config.density];
  const live = state.blocks.filter((block) => !block.dropped);
  const total = live.reduce((sum, block) => sum + block.tokens, state.systemTokens ?? 0);
  const note =
    state.status === "loading"
      ? words.loading
      : state.status === "unavailable"
        ? words.unavailable
        : state.blocks.length === 0
          ? words.empty
          : "";
  const seen = new Set<string>();
  return (
    <ModalSheet label={words.title} title={words.title} onClose={() => viewer.close()} width={90}>
      <div className={`flex flex-col ${gap}`}>
        {state.status === "ready" && (
          <span className={theme.typography.footnote}>
            {fill(words.summary, {
              blocks: live.length + (state.systemTokens === undefined ? 0 : 1),
              tokens: total,
            })}
          </span>
        )}
        <span className={`text-subtle break-words ${theme.typography.footnote}`}>
          {words.estimate}
        </span>
        {state.error !== undefined && (
          <span className="text-danger break-words">{state.error}</span>
        )}
        {state.notice !== undefined && (
          <span className="text-success break-words">{state.notice}</span>
        )}
        {state.status === "ready" && state.systemTokens !== undefined && (
          <Card compact={config.density === "compact"}>
            <div className={`flex flex-row flex-wrap items-center ${gap}`}>
              <Chip tone="neutral" text={words.systemLabel} />
              <div className="flex-1" />
              <span className="text-subtle">
                {fill(words.tokens, { tokens: state.systemTokens })}
              </span>
            </div>
          </Card>
        )}
        {note !== "" && <span className="text-subtle">{note}</span>}
        {state.status === "ready" && pruner !== undefined && <PrunePanel pruner={pruner} />}
        {state.blocks.map((block) => {
          const first = !seen.has(block.turn);
          seen.add(block.turn);
          return (
            <BlockRow
              key={block.id}
              viewer={viewer}
              block={block}
              first={first}
              confirming={state.confirming === block.turn}
            />
          );
        })}
      </div>
    </ModalSheet>
  );
}
