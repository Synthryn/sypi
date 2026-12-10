import type { IconId } from "../../theme/tokens.ts";

/** A group of rows that only say something about an account: which one, and what. */
export const notes = (
  id: string,
  title: string,
  icon: IconId,
  rows: readonly {
    readonly provider: string;
    readonly reason?: string;
    readonly notice?: string;
  }[],
) => ({
  id,
  rowPrefix: `model-${id}`,
  title,
  items: rows.map((row, at) => ({
    id: String(at),
    label: row.provider,
    icon,
    description: row.reason ?? row.notice ?? "",
    isDisabled: true,
  })),
});
