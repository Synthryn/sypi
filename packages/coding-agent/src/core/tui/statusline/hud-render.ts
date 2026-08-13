/**
 * sypi-statusline/hud-render — the render pass itself: state in, colored spans
 * out, then the theme paint. Also the statusline's public face: the vocabulary,
 * formats, registry and segment builders it composes are re-exported here, so
 * callers keep importing one module.
 */
import { rule } from "../../../extension-api.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import { formatTokens, inlineBarCells } from "./hud-format.ts";
import { CELL_SEP, joinCells, joinSoft, SEP, wrapSegments } from "./hud-layout.ts";
import { buildCells, buildSoft, warningsRow } from "./hud-segments.ts";
import { ICONS, type HudAction, type HudState, type HudStyle, type Span } from "./hud-types.ts";

/** Provider rows use a shorter icon-led form below this width. */
const COMPACT_COLUMNS = 96;
const NARROW_COLUMNS = 20;

export {
  ICONS,
  type DiffStat,
  type EgressReading,
  type FooterFactory,
  type HudState,
  type HudStyle,
  type HudTempo,
  type HudAction,
  type Segment,
  type Span,
} from "./hud-types.ts";
export {
  bar,
  barCells,
  contextColor,
  DEFAULT_CONTEXT_THRESHOLDS,
  formatDuration,
  formatElapsed,
  formatLatency,
  formatReset,
  formatTokens,
  inlineBarCells,
  usageColor,
} from "./hud-format.ts";
export { CELL_ORDER_DEFAULT, SOFT_ORDER_DEFAULT, STATUSLINE_SEGMENT_IDS } from "./hud-layout.ts";
export { providerRow, tempoSpans, warningsRow, type UsageRowOptions } from "./hud-segments.ts";

export interface HudActionRegion {
  readonly action: HudAction;
  readonly row: number;
  readonly column: number;
  readonly width: number;
}

export interface HudLayout {
  readonly lines: Span[][];
  readonly regions: readonly HudActionRegion[];
}

/** Render spans and exact semantic hit regions from the same layout pass. */
export function renderHudLayout(state: HudState, now: number, columns: number): HudLayout {
  const lines = renderHud(state, now, columns);
  const regions: HudActionRegion[] = [];
  lines.forEach((line, row) => {
    let column = 0;
    for (const span of line) {
      const width = visibleWidth(span.text);
      const previous = regions[regions.length - 1];
      if (
        span.action !== undefined &&
        previous?.action === span.action &&
        previous.row === row &&
        previous.column + previous.width === column
      ) {
        regions[regions.length - 1] = { ...previous, width: previous.width + width };
      } else if (span.action !== undefined && width > 0) {
        regions.push({ action: span.action, row, column, width });
      }
      column += width;
    }
  });
  return { lines, regions };
}

/** Pure HUD renderer: state → lines of colored spans (no ANSI, no I/O). */
export function renderHud(state: HudState, now: number, columns: number): Span[][] {
  if (columns <= NARROW_COLUMNS) return renderNarrowHud(state, columns);
  const cells = inlineBarCells(columns);

  const l1 = wrapSegments(buildCells(state, now, state.order), columns, CELL_SEP.text, 2).map(
    joinCells,
  );

  // separator rule between an open Convention-A board and the footer, so the
  // board's last row doesn't visually run into the statusline (core `rule`).
  const ruleRow: Span[][] =
    state.overlayOpen === true && columns > 0
      ? [[{ color: "dim", text: rule()(columns)[0] ?? "" }]]
      : [];

  let softRows = wrapSegments(
    buildSoft(state, now, cells, columns < COMPACT_COLUMNS, state.order),
    columns,
    SEP.text,
  );
  if (columns >= COMPACT_COLUMNS && softRows.length > 1) {
    // Keep provider names while the full rows fit; compact them only when that
    // removes a wrapped row and recovers the unused trailing width.
    const compactRows = wrapSegments(
      buildSoft(state, now, cells, true, state.order),
      columns,
      SEP.text,
    );
    if (compactRows.length < softRows.length) softRows = compactRows;
  }
  const l2 = softRows.map(joinSoft);

  // An order can list only line-1 ids or only line-2 ids; a line with no
  // segments is left out rather than reserving a blank footer row.
  const body: Span[][] = [];
  body.push(...l1, ...l2);
  const warn = warningsRow(state);
  if (warn.length > 0) body.push(warn);
  const status = footerStatusRow(state, columns);
  if (status.length > 0) body.push(status);
  // The rule only separates a board from the footer, so it needs a footer.
  return body.length === 0 ? [] : [...ruleRow, ...body];
}

function footerStatusRow(state: HudState, columns: number): Span[] {
  const statuses = state.footerStatuses;
  if (statuses === undefined || statuses.length === 0) return [];
  const text = truncateToWidth(statuses.join(" · "), Math.max(1, columns), "...");
  return text === "" ? [] : [{ color: "dim", text }];
}

function renderNarrowHud(state: HudState, columns: number): Span[][] {
  const context =
    state.contextPercent === undefined
      ? `${ICONS.profile} ${state.profile}`
      : `${ICONS.context} ${Math.round(state.contextPercent)}%${
          state.contextWindow === undefined ? "" : ` ${formatTokens(state.contextWindow)}`
        }`;
  const separator = " · ";
  const modelWidth = Math.max(1, columns - visibleWidth(separator) - visibleWidth(context));
  const model = truncateToWidth(state.modelName, modelWidth, "…");
  return [
    [
      { color: "accent", text: model, action: "model" },
      { color: "accent", text: separator },
      {
        color: "accent",
        text: context,
        action: state.contextPercent === undefined ? "profile" : "context",
      },
    ],
  ];
}

/** Apply theme colors to rendered span lines (chip bg when the style has one). */
export function paint(lines: Span[][], style: HudStyle): string[] {
  return lines.map((line) =>
    line
      .map((span) => {
        const painted = style.fg(span.color, span.text);
        return span.bg !== undefined && style.bg !== undefined
          ? style.bg(span.bg, painted)
          : painted;
      })
      .join(""),
  );
}
