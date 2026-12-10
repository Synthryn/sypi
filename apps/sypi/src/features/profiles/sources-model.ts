import type { ExternalItem } from "../../runtime/profile-transfer.ts";
import { importRows, type ImportRow } from "../onboarding/import-tree.ts";
import type { Preview } from "./editor-state.ts";

export type Sheet = Extract<Preview, { kind: "sources" }>;

/** The sheet's tree rows, `page` entries of a folder at a time. */
export const sheetRows = (sheet: Sheet, page: number): readonly ImportRow[] =>
  importRows(sheet.found, sheet, page);

/** The item under the highlight, when the highlighted row is one. */
export function currentItem(sheet: Sheet, page: number): ExternalItem | undefined {
  const row = sheetRows(sheet, page)[sheet.cursor];
  return row?.kind === "item" ? row.item : undefined;
}
