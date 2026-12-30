import type { ReactElement, ReactNode } from "react";
import type { Candidate } from "./providers.ts";

/** The id of a completion's row, which the field with the focus names as the active one. */
export const completionRowId = (item: Candidate): string => `completion-row-${item.key}`;

/** A completion's row as a screen reader takes it: one option of the list, by place and name. */
export function CompletionOption({
  item,
  index,
  total,
  selected,
  children,
}: {
  readonly item: Candidate;
  readonly index: number;
  readonly total: number;
  readonly selected: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      id={completionRowId(item)}
      role="option"
      aria-label={[item.label, item.detail].filter(Boolean).join(", ")}
      aria-posinset={index + 1}
      aria-setsize={total}
      aria-selected={selected}
      className="flex flex-col shrink-0"
    >
      {children}
    </div>
  );
}
