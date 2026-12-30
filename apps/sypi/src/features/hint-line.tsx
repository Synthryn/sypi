import { useState, type ReactElement } from "react";
import { useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { capOf, fitHints, parseHints, type Hint } from "./key-hints.tsx";

const plain = ([key, meaning]: Hint): string => `${key} ${meaning}`.trim();
/**
 * One line of `key meaning` hints, cut with an ellipsis unless `layout.hintsOneRow` is off. Hidden on
 * a narrow window (a phone has no keys) or when `ui.pageHints` is off.
 */
export function HintLine({
  hints,
  align = "text-center",
  width,
  onNarrow = false,
  separator: own,
}: {
  readonly hints: string;
  readonly align?: string;
  /** Cells the line may use; its own box's width by default. The least important hints go first. */
  readonly width?: number;
  /** Keep the line on a narrow window too, for a page whose actions have no other cue. */
  readonly onNarrow?: boolean;
  /** Text between the hints; `ui.hintSeparator` by default. */
  readonly separator?: string;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const oneRow = config.layout.hintsOneRow;
  // Beside a sidebar the line has less than the window: what it was laid out in is the room.
  const [measured, setMeasured] = useState<number>();
  const separator = own ?? config.ui.hintSeparator;
  // Each kept hint costs its text and one separator; the last has none, so the room gains one.
  const size = (hint: Hint): number => plain(hint).length + separator.length;
  const room = (width ?? measured ?? columns - 4) + separator.length;
  const line = (oneRow ? fitHints(hints, room, size) : parseHints(hints))
    .map(([key, meaning]) => plain([capOf(key), meaning]))
    .join(separator);
  const narrow = columns < config.responsive.narrowColumns && !onNarrow;
  if (line === "" || !config.ui.pageHints || narrow) return null;
  return (
    <div
      className="flex flex-col w-full min-w-0"
      onLayoutChange={(event: DirectLayoutEvent) => setMeasured(event.contentRect.width)}
    >
      <span
        className={`${oneRow ? "truncate whitespace-pre" : "whitespace-pre-wrap break-words"} ${align} ${theme.typography.footnote}`}
      >
        {line}
      </span>
    </div>
  );
}
