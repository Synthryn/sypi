import type { PluginMessageCollapse } from "../../../protocol/src/plugin-message-collapse.ts";
import { RequestTransformRefusal } from "./request-transforms.ts";

/** The first item of a turn names it; items that belong to a turn (tool results) are undefined. */
export interface CollapseTurn {
  readonly id: string;
  readonly user: boolean;
}

const refuse = () => new RequestTransformRefusal("message.before_request", "failed");

/**
 * The items `[from, to)` a collapse replaces. Whole turns only, so a tool call is never parted
 * from its result, and never the newest user message. Anything else refuses the request.
 */
function collapseSpan(
  turns: readonly (CollapseTurn | undefined)[],
  collapse: PluginMessageCollapse,
): { readonly from: number; readonly to: number } {
  const startOf = (id: string) => turns.findIndex((turn) => turn?.id === id);
  const nextStart = (index: number) => {
    const next = turns.findIndex((turn, at) => at > index && turn !== undefined);
    return next < 0 ? turns.length : next;
  };
  const anchor = startOf(collapse.after);
  const stop = collapse.before === null ? turns.length : startOf(collapse.before);
  if (anchor < 0 || stop < 0) throw refuse();
  const from = nextStart(anchor);
  const to = stop;
  if (to < from) throw refuse();
  const newestUser = turns.findLastIndex((turn) => turn?.user === true);
  if (newestUser >= from && newestUser < to) throw refuse();
  return { from, to };
}

/**
 * The items with every collapse applied: each run becomes `report(first, text)`. Runs are found
 * on the original items, so they must not overlap; anything else refuses the request.
 */
export function applyCollapses<T>(
  items: readonly T[],
  turns: readonly (CollapseTurn | undefined)[],
  collapses: readonly PluginMessageCollapse[],
  render: (first: T, report: string) => T,
): T[] {
  const spans = collapses
    .map((collapse) => ({ ...collapseSpan(turns, collapse), report: collapse.report }))
    .toSorted((a, b) => a.from - b.from);
  const out: T[] = [];
  let at = 0;
  for (const { from, to, report } of spans) {
    if (from >= to) continue;
    if (from < at) throw new RequestTransformRefusal("message.before_request", "failed");
    out.push(...items.slice(at, from), render(items[from] as T, report));
    at = to;
  }
  return [...out, ...items.slice(at)];
}
