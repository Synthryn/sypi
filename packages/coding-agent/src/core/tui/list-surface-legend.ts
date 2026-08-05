/**
 * sypi-core/tui/legend — the key legend, generated from a surface's binding
 * table rather than written beside it, so a surface cannot advertise a key it
 * does not accept or accept one it never advertises.
 *
 * It advertises pointer affordances alongside keys, because both are
 * first-class: a user who reaches for the mouse should not have to guess that
 * clicking works. Narrow terminals drop the pointer hints first, then the
 * verbs, then everything but dismiss — the last thing a user needs is the way
 * out.
 *
 * House legend convention — the one source of truth for how a legend is
 * spelled, hand-written or generated:
 *
 *   - KEY NAMES. Arrow keys are glyphs — "↑↓" (never "up/down" or "arrows"),
 *     "←"/"→" for horizontal; key and pointer forms join with "/"
 *     ("↑↓/wheel"). The selection cursor glyph is "→" (never ">" or "›").
 *   - SEPARATOR. One separator throughout a single legend, never a mix. Both
 *     " · " (this module, and most list surfaces) and two spaces (the composer:
 *     "enter send  / palette  tab complete", and the setup surfaces) shipped
 *     and both read cleanly; picking a fleet-wide winner is a follow-up, so
 *     this is deliberately not a rule about which one.
 *   - VERBS. One word per role, bare (no "to " prefix): committing the
 *     highlighted row (enter, optionally with click — see
 *     {@link COMMIT_BINDING}) is "select"; saving an edited value through a
 *     dedicated confirm key (`tui.select.confirm`, often paired with ctrl-s) is
 *     "save"; confirming a yes/no destructive prompt is "confirm" — a distinct
 *     role from "save", which always implies an edit being persisted.
 *   - DISMISS. Esc is "close" when it leaves the surface, and "back" when it
 *     returns to a named parent the user came from (the settings, profile and
 *     setup wizards; first-time-setup.ts's "esc setup options" names its
 *     destination outright). "cancel" is drift, not a third role.
 *   - A keyboard-only dismiss binding advertises "q/esc" whenever q is bound
 *     as its alternate — see {@link DISMISS_BINDING} — matching every sibling.
 *
 * The anchors exist to end unlabelled synonym drift, not to erase real
 * distinctions: a surface may use a more specific verb where the key does
 * something genuinely distinct, documented in place. Known stragglers, not yet
 * converted: "up/down" in first-time-setup.ts and theme-gallery.ts, and "esc
 * cancel" in setup-appearance.ts, setup-connection.ts and builtin-review.ts.
 */
import type { Foreground } from "./span.ts";
import { truncateToWidth, visibleWidth } from "./width.ts";
import type { Binding } from "./list-surface-event.ts";
import type { LineBuilder } from "./component.ts";

const SEPARATOR = " · ";

/** One legend entry, already reduced to the three strings a row can show. */
export interface LegendCell {
  readonly keyHint: string;
  readonly pointerHint: string;
  readonly action: string;
}

/** The legend cells for a binding table, in table order. */
export function legendCells(bindings: readonly Binding[]): readonly LegendCell[] {
  return bindings
    .filter((binding) => binding.keyHint !== "" || binding.pointerHint !== "")
    .map((binding) => ({
      keyHint: binding.keyHint,
      pointerHint: binding.pointerHint,
      action: binding.action,
    }));
}

/** The dismiss cell is the one kept longest — always the last that fits. */
function isDismiss(cell: LegendCell): boolean {
  return cell.action === "close";
}

function joinCells(cells: readonly LegendCell[], render: (cell: LegendCell) => string): string {
  return cells
    .map(render)
    .filter((text) => text !== "")
    .join(SEPARATOR);
}

function withPointer(cell: LegendCell): string {
  const keys =
    cell.keyHint !== "" && cell.pointerHint !== ""
      ? `${cell.keyHint}/${cell.pointerHint}`
      : cell.keyHint + cell.pointerHint;
  return cell.action === "" ? keys : `${keys} ${cell.action}`;
}

function keysOnly(cell: LegendCell): string {
  const keys = cell.keyHint !== "" ? cell.keyHint : cell.pointerHint;
  return cell.action === "" ? keys : `${keys} ${cell.action}`;
}

function bareKeys(cell: LegendCell): string {
  return cell.keyHint !== "" ? cell.keyHint : cell.pointerHint;
}

/**
 * The collapse ladder, widest first. Every rung is a complete, legible legend;
 * none is a truncation of the one above it.
 */
function candidates(cells: readonly LegendCell[]): readonly string[] {
  const exit = cells.filter(isDismiss);
  return [
    joinCells(cells, withPointer),
    joinCells(cells, keysOnly),
    joinCells(cells, bareKeys),
    joinCells(exit, keysOnly),
    joinCells(exit, bareKeys),
  ];
}

/**
 * The widest legend that fits `width`. Falls back to a truncated last rung
 * rather than throwing or overflowing, so 20 columns still shows a way out.
 */
export function legendText(bindings: readonly Binding[], width: number): string {
  const cells = legendCells(bindings);
  if (cells.length === 0) return "";
  const room = Math.max(0, Math.floor(width));
  if (room === 0) return "";
  let last = "";
  for (const candidate of candidates(cells)) {
    if (candidate === "") continue;
    last = candidate;
    if (visibleWidth(candidate) <= room) return candidate;
  }
  return last === "" ? "" : truncateToWidth(last, room, "…");
}

/** The legend as a one-line `LineBuilder`, painted dim. Empty table → no row. */
export function legendLine(bindings: readonly Binding[], fg: Foreground): LineBuilder {
  return (width) => {
    const text = legendText(bindings, width);
    return text === "" ? [] : [fg("dim", text)];
  };
}
