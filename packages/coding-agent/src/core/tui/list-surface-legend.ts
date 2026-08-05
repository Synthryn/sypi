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
 * House legend convention (PR #11 cycle 2, T-1017) — every legend, hand-written
 * or generated, follows one style so surfaces read as one product:
 *   - cells separated by TWO SPACES (matches the composer legend:
 *     "enter send  / palette  tab complete");
 *   - arrow keys named with glyphs — "↑↓" (never "up/down" or "arrows"),
 *     "←"/"→" for horizontal; key and pointer forms join with "/" ("↑↓/wheel");
 *   - the selection cursor glyph is "→" (never ">" or "›").
 * The settings, profiles, doctor, and footer surfaces follow it; this module's
 * " · " separator and other surfaces' legends are the pending follow-up.
 *
 * House legend verbs (PR #11 cycle 2, T-1071) — one word per role, bare (no
 * "to " prefix), fleet-wide:
 *   - dismiss (esc, optionally with "q/" when q is also bound — see
 *     {@link DISMISS_BINDING}) is always "close", even where esc pops one
 *     level of a multi-depth surface rather than exiting it outright;
 *   - a keyboard-only dismiss binding advertises "q/esc" whenever q is bound
 *     as its alternate, matching every sibling surface;
 *   - committing the highlighted row (enter, optionally with click — see
 *     {@link COMMIT_BINDING}) is "select";
 *   - saving an edited value through a dedicated confirm key (`tui.select.confirm`,
 *     often paired with ctrl-s) is "save";
 *   - confirming a yes/no destructive prompt (e.g. a delete confirmation) is
 *     "confirm" — a distinct role from "save", which always implies an edit
 *     being persisted.
 * A surface may still use a more specific verb than these anchors where the
 * key does something genuinely distinct from the role above (documented in
 * place, e.g. first-time-setup.ts's "esc back"/"esc setup options", which
 * name two different destinations in a multi-step wizard) — the anchors exist
 * to end unlabelled synonym drift, not to erase real distinctions.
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
