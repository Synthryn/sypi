import type { ExternalItem } from "../../runtime/profile-transfer.ts";
import type { Preview } from "./editor-state.ts";

export type Sheet = Extract<Preview, { kind: "sources" }>;

export const itemsOf = (sheet: Sheet): ExternalItem[] =>
  sheet.found.flatMap((source) => source.items);

/** The cursor moved by `delta`, kept on a listed item. */
export const moved = (sheet: Sheet, delta: number): Sheet => ({
  ...sheet,
  cursor: Math.max(0, Math.min(itemsOf(sheet).length - 1, sheet.cursor + delta)),
});

/** The item at `at` (or the cursor) checked or unchecked; a blocked item only takes the cursor. */
export function toggled(sheet: Sheet, at = sheet.cursor): Sheet {
  const items = itemsOf(sheet);
  const cursor = Math.max(0, Math.min(items.length - 1, at));
  const item = items[cursor];
  if (item === undefined || item.blocked !== undefined) return { ...sheet, cursor };
  const checked = sheet.checked.includes(item.id)
    ? sheet.checked.filter((id) => id !== item.id)
    : [...sheet.checked, item.id];
  return { ...sheet, cursor, checked };
}

export const chosen = (sheet: Sheet): ExternalItem[] =>
  itemsOf(sheet).filter((item) => sheet.checked.includes(item.id));
