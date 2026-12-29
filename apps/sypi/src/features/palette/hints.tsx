import type { ReactElement } from "react";
import { cells } from "../../text/graphemes.ts";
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
    const wide = cells(word);
    if (rows === 0 || used + 1 + wide > width) {
      rows += 1;
      used = wide;
    } else used += 1 + wide;
  }
  return rows;
}

/** The palette's footer hint row; `{scopes}` expands to one item per scope word. */
export function PaletteHints({
  hints,
  scopes,
  quiet = false,
  apart = false,
}: {
  hints: string;
  scopes: readonly string[];
  /** The spotlight palette's footer: right under the list, its rule full width. */
  quiet?: boolean;
  /** Keep the column gap above the quiet rule: the last entry ends in a line of small print. */
  apart?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  // The rule crosses the sheet's side padding only; the words stay on its content column.
  const [out, side] =
    useMetrics().page === 2 ? ["-mx-col-2", "px-col-2"] : ["-mx-col-1", "px-col-1"];
  return (
    <div
      className={`${quiet ? (apart ? "" : "-mt-1") : "-mb-row-1"} ${out} ${side} flex flex-row flex-wrap items-center gap-x-col-1 min-h-[1rem] border-t border-hair ${theme.typography.footnote}`}
    >
      {words(hints, scopes).map((word, index) => (
        <span key={`${index}${word}`}>{word}</span>
      ))}
    </div>
  );
}
