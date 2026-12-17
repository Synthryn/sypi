import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { fitHints, parseHints, type Hint } from "./key-hints.tsx";

const plain = ([key, meaning]: Hint): string => `${key} ${meaning}`.trim();
const caps = ([key, meaning]: Hint): Hint => [
  key.replace(/(^|\+)([a-z])/gu, (_all, lead: string, c: string) => lead + c.toUpperCase()),
  meaning,
];

/**
 * The one quiet footnote line of a view's key hints (DESIGN section 5): `key meaning` pairs joined
 * by a separator, cut with an ellipsis rather than wrapped (`layout.hintsOneRow` off lets them wrap). A phone has no keys to hint at, so a narrow
 * window shows nothing; `ui.pageHints` turns the line off everywhere.
 */
export function HintLine({
  hints,
  align = "text-center",
  width,
  onNarrow = false,
  capitalize = false,
  separator: own,
}: {
  readonly hints: string;
  /** Alignment class for the line. */
  readonly align?: string;
  /** Cells the line may use; the window less its padding by default. The least important hints go first. */
  readonly width?: number;
  /** Keep the line on a narrow window too, for a page whose actions have no other cue. */
  readonly onNarrow?: boolean;
  /** Write each key cap with capitals (`Ctrl+K`), as the landing does. */
  readonly capitalize?: boolean;
  /** Text between the hints; `ui.hintSeparator` by default. */
  readonly separator?: string;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const oneRow = config.layout.hintsOneRow;
  const separator = own ?? config.ui.hintSeparator;
  // Each kept hint costs its text and one separator; the last has none, so the room gains one.
  const size = (hint: Hint): number => plain(hint).length + separator.length;
  const room = (width ?? columns - 4) + separator.length;
  const line = (oneRow ? fitHints(hints, room, size) : parseHints(hints))
    .map((hint) => plain(capitalize ? caps(hint) : hint))
    .join(separator);
  const narrow = columns < config.responsive.narrowColumns && !onNarrow;
  if (line === "" || !config.ui.pageHints || narrow) return null;
  return (
    <span
      className={`${oneRow ? "truncate whitespace-pre" : "whitespace-pre-wrap break-words"} ${align} ${theme.typography.footnote}`}
    >
      {line}
    </span>
  );
}
