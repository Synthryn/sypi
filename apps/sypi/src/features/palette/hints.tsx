import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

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
  zen = false,
}: {
  hints: string;
  scopes: readonly string[];
  /** The spotlight palette's footer: right under the list, its rule full width. */
  quiet?: boolean;
  /** Zen's hint line: the scope words as plain text on the page, no rule above. */
  zen?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  if (zen)
    return (
      <div className={theme.typography.footnote}>
        {hints.replace("{scopes}", scopes.join(", "))}
      </div>
    );
  return (
    <div
      className={`${quiet ? "-mt-1 px-col-2" : "-mb-row-1 px-col-3"} -mx-col-3 flex flex-row flex-wrap items-center gap-x-col-1 min-h-[1rem] border-t border-hair ${theme.typography.footnote}`}
    >
      {words(hints, scopes).map((word, index) => (
        <span key={`${index}${word}`}>{word}</span>
      ))}
    </div>
  );
}
