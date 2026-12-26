import type { CommandPaletteItem } from "@synthryn/sytui";
import type { IconId } from "../../theme/tokens.ts";
import { rank } from "./scopes.ts";

/** One body height for desktop searchable modals, so loading, empty, error and loaded states share a frame. */
export const paletteBodyRows = (viewportRows: number): number =>
  Math.max(10, Math.min(28, viewportRows - 10));

/** An entry of the palette; `icon` is the glyph in the column before its label. */
export interface PaletteItem extends CommandPaletteItem {
  readonly icon?: IconId;
  /** Zen marks a row of a choice (a model): set, it gets a mark column, filled for the one in use. */
  readonly current?: boolean;
  /** The action's other name (key or slash command), drawn beside `shortcut` where there is room. */
  readonly alternate?: string;
  /** Stable key for its test id when `id` is volatile (e.g. carries a credential id). */
  readonly testKey?: string;
}

/** A group of entries: a list, or a function of the query that answers for itself. */
export interface PaletteSource {
  readonly id: string;
  readonly title?: string;
  /** Test id prefix of its rows, `<area>-row`; default `palette-item`. */
  readonly rowPrefix?: string;
  readonly items: readonly PaletteItem[] | ((query: string) => readonly PaletteItem[]);
}

export interface Result {
  readonly key: string;
  /** `<prefix>-<item id>`; a row that repeats an earlier one (a favourite also listed in all models) adds its source. */
  readonly testId: string;
  readonly item: PaletteItem;
  readonly source: PaletteSource;
}

/** The entries of `sources` for `query`, in groups by title, at most `max` in all, and how many were left out. */
export function grouped(
  sources: readonly PaletteSource[],
  query: string,
  max: number,
  /** Most results all pages together list; what lies beyond is not counted as left. */
  limit = Infinity,
): {
  readonly groups: readonly { readonly title: string; readonly results: readonly Result[] }[];
  readonly left: number;
} {
  const byTitle = new Map<string, Result[]>();
  const seen = new Set<string>();
  let count = 0;
  let left = 0;
  for (const source of sources) {
    const found =
      typeof source.items === "function" ? source.items(query) : rank(source.items, query);
    for (const [index, item] of found.entries()) {
      if (count >= max || count >= limit) {
        left += found.length - index;
        break;
      }
      const title = item.group ?? source.title ?? "";
      const list = byTitle.get(title) ?? [];
      byTitle.set(title, list);
      const plain = `${source.rowPrefix ?? "palette-item"}-${item.testKey ?? item.id}`;
      let testId = seen.has(plain) ? `${plain}-${source.id}` : plain;
      // Rows that still repeat (sessions with one title) take their place in the list.
      for (let n = 2; seen.has(testId); n += 1) testId = `${plain}-${n}`;
      seen.add(plain);
      seen.add(testId);
      list.push({ key: `${source.id.length}:${source.id}:${item.id}`, testId, item, source });
      count += 1;
    }
  }
  return {
    groups: [...byTitle].map(([title, results]) => ({ title, results })),
    left: Math.max(0, Math.min(count + left, limit) - count),
  };
}
