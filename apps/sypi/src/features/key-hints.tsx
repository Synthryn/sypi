import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Capped, LESS_ONE_CELL } from "../ui/rounded.tsx";

/** A hint line as `[key, meaning]` pairs: entries split on two spaces, the first word is the key. */
export function parseHints(hints: string): readonly (readonly [string, string])[] {
  return hints
    .split(/\s{2,}/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [key = "", ...rest] = entry.split(" ");
      return [key, rest.join(" ")] as const;
    });
}

export type Hint = readonly [key: string, meaning: string];

/** Cells an entry takes: its keycap padding (2), a space before the meaning, and the gap after it (3). */
const sizeOf = ([key, meaning]: Hint): number =>
  key.length + 2 + (meaning === "" ? 0 : meaning.length + 1) + 3;

/** Esc and Enter outrank the other hints: they close and confirm, so they are the last to go. */
const rank = (key: string, at: number): number => (key === "Esc" ? -2 : key === "Enter" ? -1 : at);

/**
 * The hints that fit one row of `width` cells: entries are kept in order of importance (Esc,
 * Enter, then as written) until the row is full, and drawn in their written order.
 */
export function fitHints(
  hints: string,
  width: number,
  size: (hint: Hint) => number = sizeOf,
): readonly Hint[] {
  const byRank = parseHints(hints)
    .map((hint, at) => ({ hint, at, rank: rank(hint[0], at) }))
    .toSorted((a, b) => a.rank - b.rank);
  const kept: typeof byRank = [];
  let used = 0;
  for (const entry of byRank) {
    const cells = size(entry.hint);
    if (used + cells > width && kept.length > 0) continue;
    used += cells;
    kept.push(entry);
  }
  return kept.toSorted((a, b) => a.at - b.at).map((entry) => entry.hint);
}

/** Rows the hints take in a line `width` cells wide: one when they are kept to one row, else they wrap. */
export function hintRows(hints: string, width: number, oneRow: boolean): number {
  if (oneRow) return 1;
  let rows = 1;
  let used = 0;
  for (const entry of parseHints(hints)) {
    const size = sizeOf(entry);
    if (used > 0 && used + size > width) {
      rows++;
      used = 0;
    }
    used += size;
  }
  return rows;
}

/**
 * Key hints as small keycap chips followed by what they do. Kept to one row (the least important
 * left out) or wrapped onto more, as `layout.hintsOneRow` says; `inset` is the cells the line
 * loses to the padding around it.
 */
export function KeyHints({
  hints,
  align = "",
  inset = 4,
}: {
  readonly hints: string;
  /** Extra classes for the row, e.g. `justify-center`. */
  readonly align?: string;
  readonly inset?: number;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const shown = config.layout.hintsOneRow ? fitHints(hints, columns - inset) : parseHints(hints);
  return (
    <div className={`flex flex-row flex-wrap gap-x-3 ${align} ${theme.typography.chrome}`}>
      {shown.map(([key, meaning]) => (
        <div key={`${key} ${meaning}`} className="flex flex-row gap-1 shrink-0">
          <Capped
            fill="bg-mist"
            radius="rounded-chip"
            pad="px-chip-x"
            capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
            frame="shrink-0"
            className="text-ink"
          >
            {key}
          </Capped>
          {meaning !== "" && <span className="text-subtle shrink-0">{meaning}</span>}
        </div>
      ))}
    </div>
  );
}
