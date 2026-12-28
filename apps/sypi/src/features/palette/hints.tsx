import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";

function words(hints: string, scopes: readonly string[]): readonly string[] {
  return hints
    .split(/(\{scopes\})/u)
    .flatMap((part) => (part === "{scopes}" ? scopes : part.trim() === "" ? [] : [part.trim()]));
}

/** Rows the hint row wraps to in `width` cells, one cell between items as drawn. */
export function hintRows(hints: string, scopes: readonly string[], width: number): number {
  let rows = 0;
  let used = 0;
  for (const word of words(hints, scopes)) {
    const cells = word.length;
    if (rows === 0 || used + 1 + cells > width) {
      rows += 1;
      used = cells;
    } else used += 1 + cells;
  }
  return rows;
}

/** The palette's footer hint row; `{scopes}` expands to one item per scope word. */
export function PaletteHints({
  hints,
  scopes,
  quiet = false,
  fullscreen = false,
}: {
  hints: string;
  scopes: readonly string[];
  /** The spotlight palette's footer: right under the list, its rule full width. */
  quiet?: boolean;
  /** A full-screen sheet has no border for the rule to stop at. */
  fullscreen?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  // A card insets its content by its border (one cell) and padding: the rule crosses only the padding.
  const inset = useMetrics().page - (fullscreen ? 0 : 1);
  const out = inset === 2 ? "-mx-col-2" : inset === 1 ? "-mx-col-1" : "";
  return (
    <div
      className={`${quiet ? "-mt-1 px-col-2" : "-mb-row-1 px-col-3"} ${out} flex flex-row flex-wrap items-center gap-x-col-1 min-h-[1rem] border-t border-hair ${theme.typography.footnote}`}
    >
      {words(hints, scopes).map((word, index) => (
        <span key={`${index}${word}`}>{word}</span>
      ))}
    </div>
  );
}
