import { Markdown } from "sytui";
import { PRESSED } from "../../ui/surfaces.tsx";
import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectBlock, selectMessage, selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { ThinkingProps } from "./message.tsx";

/** First non-empty line of a thinking block: the collapsed summary. */
const summaryOf = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

export function thinkingBlock(client: ClientStore): (props: ThinkingProps) => ReactElement {
  return function ThinkingBlock({ blockId }) {
    const { theme, config } = useEnvironment();
    const t = config.transcript;
    const block = useStore(client, (s) => selectBlock(s, blockId));
    const sessionId = useStore(client, (s) => selectMessage(s, block?.messageId ?? "")?.sessionId);
    const toggled = useStore(
      client,
      (s) => sessionId !== undefined && blockId in selectSessionUi(s, sessionId).expanded,
    );
    if (block === undefined || sessionId === undefined) return <></>;
    const open = t.thinkingCollapsed === toggled;
    return (
      <div className="flex flex-col">
        <button
          data-testid={`thinking-${blockId}`}
          className={`flex flex-row gap-1 ${PRESSED} ${theme.typography.chrome} text-subtle`}
          onClick={() => client.toggleExpanded(sessionId, blockId)}
        >
          <span>{open ? t.thinkingOpenGlyph : t.thinkingClosedGlyph}</span>
          <span className="italic">{t.thinkingLabel}</span>
          {!open && <span className="truncate">{summaryOf(block.text)}</span>}
        </button>
        {open && (
          <div className="text-subtle">
            <Markdown source={block.text} streaming={false} />
          </div>
        )}
      </div>
    );
  };
}
