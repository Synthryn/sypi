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
}: {
  readonly hints: string;
  /** Alignment class for the line. */
  readonly align?: string;
  /** Cells the line may use; the window less its padding by default. The least important hints go first. */
  readonly width?: number;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const oneRow = config.layout.hintsOneRow;
  const line = (oneRow ? fitHints(hints, width ?? columns - 4) : parseHints(hints))
    .map(([key, meaning]) => `${key} ${meaning}`.trim())
    .join(config.ui.hintSeparator);
  if (line === "" || !config.ui.pageHints || columns < config.responsive.narrowColumns) return null;
  return (
    <span
      className={`${oneRow ? "truncate" : "break-words"} ${align} ${theme.typography.footnote}`}
    >
      {line}
    </span>
  );
}
