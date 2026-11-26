import type { CommandPaletteItem } from "sytui";

/** Letters and digits only, lower-cased: "GPT-6.1-Sol" and "gpt 61 sol" both become words of "gpt61sol". */
export const squash = (text: string): string =>
  text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");

/** How well one query word finds an item, 0 when it does not. */
function wordScore(word: string, label: string, hidden: string): number {
  const at = label.indexOf(word);
  if (at >= 0) return at === 0 ? 120 : 100;
  if (hidden.includes(word)) return 40;
  let from = 0;
  for (const char of word) {
    from = label.indexOf(char, from) + 1;
    if (from === 0) return 0;
  }
  return 10;
}

/**
 * The items a query finds, best first. Punctuation, case and spaces do not matter, and the words
 * of the query may come in any order: "6.1-Sol", "61sol" and "sol 6.1" all find "GPT-6.1-Sol".
 * Every word must match the label (as a run, or as letters in order) or the hidden keywords.
 */
export function searchItems(
  items: readonly CommandPaletteItem[],
  query: string,
): readonly CommandPaletteItem[] {
  const words = query
    .split(/\s+/u)
    .map(squash)
    .filter((word) => word !== "");
  if (words.length === 0) return items;
  const found: { item: CommandPaletteItem; score: number }[] = [];
  for (const item of items) {
    const label = squash(item.label);
    const hidden = squash(item.keywords ?? "");
    let score = 0;
    for (const word of words) {
      const part = wordScore(word, label, hidden);
      if (part === 0) {
        score = 0;
        break;
      }
      score += part;
    }
    if (score > 0) found.push({ item, score });
  }
  return found.toSorted((a, b) => b.score - a.score).map((entry) => entry.item);
}
