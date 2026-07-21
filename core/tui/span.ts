/**
 * jardopi-core/tui/span — reset-safe styled text (primitives tier, T-335).
 *
 * `theme.fg` closes every painted run with an SGR foreground reset, so naive
 * nesting — `fg("error", "a " + fg("syntaxKeyword", "kw") + " b")` — loses the
 * outer colour the moment the inner reset lands: " b" renders in the default
 * colour. Call sites worked around it by painting tokens independently and
 * concatenating (jardopi-tools' paintCode: "coloured independently and
 * concatenated — never nested"). The span tree retires that workaround: styles
 * nest structurally, and `renderSpans` flattens the tree into runs painted with
 * each leaf's innermost role — concatenated, never nested — so a token colour
 * inside a line colour always survives.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Fg } from "../card.ts";

/** A styled-text tree: plain leaves, arrays concatenate, spans set a role. */
export type StyledText = string | StyledSpan | readonly StyledText[];

/** A subtree painted in `role`; child spans override for their own content. */
export interface StyledSpan {
  readonly role: ThemeColor;
  readonly content: readonly StyledText[];
}

/** Style `content` with a theme role — nest freely, rendering stays reset-safe. */
export function span(role: ThemeColor, ...content: StyledText[]): StyledSpan {
  return { role, content };
}

/** One flattened paint run: contiguous text sharing an effective role. */
interface Run {
  role: ThemeColor | undefined;
  text: string;
}

/** Collect `node` into paint runs, coalescing neighbours with the same role. */
function flatten(node: StyledText, role: ThemeColor | undefined, runs: Run[]): void {
  if (typeof node === "string") {
    if (node === "") return;
    const last = runs.at(-1);
    if (last !== undefined && last.role === role) last.text += node;
    else runs.push({ role, text: node });
    return;
  }
  if ("role" in node) {
    for (const child of node.content) flatten(child, node.role, runs);
    return;
  }
  for (const child of node) flatten(child, role, runs);
}

/**
 * Flatten a styled tree into one ANSI string. Each run is painted with its
 * innermost enclosing role via `fg` and concatenated, so a child's trailing
 * reset can never strip an ancestor's colour; text outside any span renders
 * unpainted.
 */
export function renderSpans(text: StyledText, fg: Fg): string {
  const runs: Run[] = [];
  flatten(text, undefined, runs);
  let out = "";
  for (const run of runs) out += run.role === undefined ? run.text : fg(run.role, run.text);
  return out;
}

/** Visible column width of a styled tree (pi-tui measured — wide glyphs count 2). */
export function styledWidth(text: StyledText): number {
  const runs: Run[] = [];
  flatten(text, undefined, runs);
  let total = 0;
  for (const run of runs) total += visibleWidth(run.text);
  return total;
}
