import { rowStart } from "../../ui/long-text.ts";
import { isVeryLong, LongMarkdown } from "../../ui/long-text-view.tsx";
import { Chevron, Collapse } from "../../ui/collapse.tsx";
import { PRESSED } from "../../ui/surfaces.tsx";
import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { selectBlock, selectMessage, selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { ThinkingProps } from "./message.tsx";
import { isStreaming } from "./streaming.ts";
import type { TurnMetas } from "./turn-meta.ts";

/** First non-empty line of a thinking block: the collapsed summary. */
export const summaryOf = (text: string): string =>
  rowStart(
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? "",
  );

const NO_METAS: Store<TurnMetas> = createStore<TurnMetas>({});

function thinkingHeading(
  label: string,
  live: boolean,
  secs: number | undefined,
  ascii: boolean,
): string {
  const ellipsis = ascii ? "..." : "\u2026";
  if (label === "Thinking") {
    if (live) return `Thinking${ellipsis}`;
    if (secs !== undefined) return `Thought for ${secs}s`;
    return "Thinking";
  }
  if (live) return `${label}${ellipsis}`;
  if (secs !== undefined) return `${label} ${ascii ? "-" : "\u00b7"} ${secs}s`;
  return label;
}

export function thinkingBlock(
  client: ClientStore,
  metas: Store<TurnMetas> = NO_METAS,
): (props: ThinkingProps) => ReactElement {
  return function ThinkingBlock({ blockId }) {
    const { theme, config } = useEnvironment();
    const t = config.transcript;
    const block = useStore(client, (s) => selectBlock(s, blockId));
    const messageId = block?.messageId ?? "";
    const sessionId = useStore(client, (s) => selectMessage(s, messageId)?.sessionId);
    const live = useStore(client, (s) => messageId !== "" && isStreaming(s, messageId));
    const meta = useStore(metas, (all) => (messageId === "" ? undefined : all[messageId]));
    const toggled = useStore(
      client,
      (s) => sessionId !== undefined && blockId in selectSessionUi(s, sessionId).expanded,
    );
    if (block === undefined || sessionId === undefined) return <></>;
    const open = t.thinkingCollapsed === toggled;
    const secs =
      meta?.startedAt !== undefined && meta.endedAt !== undefined
        ? Math.max(1, Math.round((meta.endedAt - meta.startedAt) / 1000))
        : undefined;
    const ascii = config.appearance.ascii;
    const heading = thinkingHeading(t.thinkingLabel, live, secs, ascii);
    const closedGlyph = ascii && t.thinkingClosedGlyph === "\u25b8" ? ">" : t.thinkingClosedGlyph;
    const openGlyph = ascii && t.thinkingOpenGlyph === "\u25be" ? "v" : t.thinkingOpenGlyph;
    const summary = summaryOf(block.text);
    // SyTUI paints a side border as one text of all its rows, which may not pass 64 KiB.
    const side = isVeryLong(block.text) ? "" : "border-l border-hair";
    return (
      <div className="flex flex-col text-subtle">
        <button
          data-testid={`thinking-${blockId}`}
          aria-expanded={open}
          className={`flex flex-col self-start max-w-full rounded-control ${PRESSED} ${theme.typography.chrome} text-subtle data-[hovered]:bg-mist data-[hovered]:text-ink`}
          onClick={() => client.toggleExpanded(sessionId, blockId)}
        >
          {/* The kit lets a button wrap, so the line is one unwrapping row inside it. */}
          <div className="flex flex-row flex-nowrap items-center gap-1 w-full min-w-0">
            <Chevron open={open} closed={closedGlyph} opened={openGlyph} />
            <span className="shrink-0 italic">{heading}</span>
            {!open && summary !== "" && <span className="min-w-0 truncate">{summary}</span>}
          </div>
        </button>
        <Collapse open={open}>
          <div
            className={`ml-col-1 ${side} pl-col-2 italic text-subtle ${theme.typography.footnote}`}
          >
            <LongMarkdown source={block.text} streaming={live} />
          </div>
        </Collapse>
      </div>
    );
  };
}
