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
 *
 * A span may also carry a *background* role (T-345): the statusline chip-cell
 * contract, where a subtle `theme.bg` sits behind a run of foreground-painted
 * text. Background arming is applied *outside* the foreground paint, so a run's
 * foreground-only reset never strips the chip — and any full `\x1b[0m` reset the
 * text already carries is re-armed, so background survives embedded reset-bearing
 * content (the editor's interior-fill contract, generalised).
 */
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Fg } from "../card.ts";

/** A background token name (`ThemeBg` is not re-exported, so derive it from Theme.bg). */
export type ThemeBg = Parameters<Theme["bg"]>[0];

/** Arm a background role behind already-painted `text` (`theme.bg`, or a test double). */
export type Bg = (role: ThemeBg, text: string) => string;

/** Theme paint/weight functions, safe to call BARE (unbound from the theme). */
export interface BoundTheme {
  readonly fg: Fg;
  readonly bg: Bg;
  readonly bold: (text: string) => string;
}

/**
 * Extract a theme's paint/weight functions as standalone callables. `theme.fg`
 * et al. are METHODS that read `this` — a core component calls them bare (e.g.
 * `renderSpans(text, fg)` → `fg(role, text)`), which would lose `this` and crash
 * on `this.fgColors`. Always pass `boundTheme(theme).fg` (never `theme.fg`) into
 * a core/tui component. The only correct extraction seam.
 */
export function boundTheme(theme: Theme): BoundTheme {
  return {
    fg: (color, text) => theme.fg(color, text),
    bg: (role, text) => theme.bg(role, text),
    bold: (text) => theme.bold(text),
  };
}

/** A styled-text tree: plain leaves, arrays concatenate, spans set a role. */
export type StyledText = string | StyledSpan | readonly StyledText[];

/**
 * A subtree painted in `role`; child spans override for their own content. An
 * optional `bg` arms a background role behind the subtree (child spans may set
 * their own or leave the inherited one).
 */
export interface StyledSpan {
  readonly role?: ThemeColor;
  readonly bg?: ThemeBg;
  readonly content: readonly StyledText[];
}

/** Style `content` with a theme role — nest freely, rendering stays reset-safe. */
export function span(role: ThemeColor, ...content: StyledText[]): StyledSpan {
  return { role, content };
}

/**
 * Arm a background role behind `content` (no foreground change of its own —
 * nest a `span` inside to colour the text). The statusline chip primitive.
 */
export function bgSpan(bg: ThemeBg, ...content: StyledText[]): StyledSpan {
  return { bg, content };
}

/** One flattened paint run: contiguous text sharing an effective fg + bg role. */
interface Run {
  role: ThemeColor | undefined;
  bg: ThemeBg | undefined;
  text: string;
}

/** Collect `node` into paint runs, coalescing neighbours with the same fg + bg role. */
function flatten(
  node: StyledText,
  role: ThemeColor | undefined,
  bg: ThemeBg | undefined,
  runs: Run[],
): void {
  if (typeof node === "string") {
    if (node === "") return;
    const last = runs.at(-1);
    if (last !== undefined && last.role === role && last.bg === bg) last.text += node;
    else runs.push({ role, bg, text: node });
    return;
  }
  if ("content" in node) {
    const nextRole = node.role ?? role;
    const nextBg = node.bg ?? bg;
    for (const child of node.content) flatten(child, nextRole, nextBg, runs);
    return;
  }
  for (const child of node) flatten(child, role, bg, runs);
}

/**
 * Flatten a styled tree into one ANSI string. Each run is painted with its
 * innermost enclosing role via `fg` and concatenated, so a child's trailing
 * reset can never strip an ancestor's colour; text outside any span renders
 * unpainted. A run carrying a background role is armed through `bg` (when one is
 * supplied) *around* its foreground paint: `theme.fg` emits a foreground-only
 * reset, so the chip background survives beneath the painted text — the
 * statusline chip-cell contract (`bg(role, fg(role, text))`).
 */
export function renderSpans(text: StyledText, fg: Fg, bg?: Bg): string {
  const runs: Run[] = [];
  flatten(text, undefined, undefined, runs);
  let out = "";
  for (const run of runs) {
    const painted = run.role === undefined ? run.text : fg(run.role, run.text);
    out += run.bg !== undefined && bg !== undefined ? bg(run.bg, painted) : painted;
  }
  return out;
}

/** Visible column width of a styled tree (pi-tui measured — wide glyphs count 2). */
export function styledWidth(text: StyledText): number {
  const runs: Run[] = [];
  flatten(text, undefined, undefined, runs);
  let total = 0;
  for (const run of runs) total += visibleWidth(run.text);
  return total;
}
