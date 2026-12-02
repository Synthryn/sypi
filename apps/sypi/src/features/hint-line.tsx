import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { fitHints, parseHints } from "./key-hints.tsx";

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
}: {
  readonly hints: string;
  /** Alignment class for the line. */
  readonly align?: string;
  /** Cells the line may use; the window less its padding by default. The least important hints go first. */
  readonly width?: number;
  /** Keep the line on a narrow window too, for a page whose actions have no other cue. */
  readonly onNarrow?: boolean;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const oneRow = config.layout.hintsOneRow;
  const line = (oneRow ? fitHints(hints, width ?? columns - 4) : parseHints(hints))
    .map(([key, meaning]) => `${key} ${meaning}`.trim())
    .join(config.ui.hintSeparator);
  const narrow = columns < config.responsive.narrowColumns && !onNarrow;
  if (line === "" || !config.ui.pageHints || narrow) return null;
  return (
    <span
      className={`${oneRow ? "truncate" : "break-words"} ${align} ${theme.typography.footnote}`}
    >
      {line}
    </span>
  );
}
