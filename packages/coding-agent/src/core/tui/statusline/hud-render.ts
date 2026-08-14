/**
 * sypi-statusline/hud-render — the render pass itself: state in, colored spans
 * out, then the theme paint. Also the statusline's public face: the vocabulary,
 * formats, registry and segment builders it composes are re-exported here, so
 * callers keep importing one module.
 */
import { rule } from "../../../extension-api.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import { formatTokens, inlineBarCells } from "./hud-format.ts";
import {
  CELL_SEP,
  fitSegments,
  joinCells,
  joinSoft,
  segmentsWidth,
  SEP,
  SOFT_ORDER_DEFAULT,
  truncateSpans,
} from "./hud-layout.ts";
import { buildCells, buildSoft, warningsRow } from "./hud-segments.ts";
import {
  ICONS,
  type HudAction,
  type HudState,
  type HudStyle,
  type Segment,
  type Span,
} from "./hud-types.ts";

/** Provider rows use a shorter icon-led form below this width. */
const COMPACT_COLUMNS = 96;
const NARROW_COLUMNS = 20;
const INLINE_SOFT_IDS = new Set(["plan", "elapsed", "dir"]);
const INLINE_SOFT_ORDER = ["plan", "elapsed", "dir"] as const;
const DEFAULT_RENDER_SOFT_ORDER = SOFT_ORDER_DEFAULT.filter((id) => id !== "goal");

interface SoftGroup {
  readonly id: string;
  readonly segments: readonly Segment[];
}

interface SoftPack {
  readonly inline: readonly Segment[];
  readonly remaining: readonly SoftGroup[];
}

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

  const cellSegments = fitSegments(buildCells(state, now, state.order), columns, CELL_SEP.text, 2);
  const l1 = cellSegments.length > 0 ? [truncateSpans(joinCells(cellSegments), columns)] : [];

  const softOrder =
    state.order === undefined || state.order.length === 0 ? DEFAULT_RENDER_SOFT_ORDER : state.order;
  const usingDefaultOrder = state.order === undefined || state.order.length === 0;
  const buildSoftGroups = (compact: boolean): SoftGroup[] =>
    softOrder
      .map(
        (id): SoftGroup => ({
          id,
          segments: buildSoft(state, now, cells, compact, [id]),
        }),
      )
      .filter((group) => group.segments.length > 0);
  const primaryWidth = segmentsWidth(cellSegments, visibleWidth(CELL_SEP.text), 2);
  const packSoft = (groups: readonly SoftGroup[]): SoftPack => {
    const priority = INLINE_SOFT_ORDER.map((id) => groups.find((group) => group.id === id)).filter(
      (group): group is SoftGroup => group !== undefined,
    );
    const candidates = usingDefaultOrder
      ? [...priority, ...groups.filter((group) => !INLINE_SOFT_IDS.has(group.id))]
      : [...groups];
    const inlineGroups: SoftGroup[] = [];
    let width = primaryWidth;
    for (const group of candidates) {
      if (group.id === "usage") continue;
      const groupWidth = segmentsWidth(group.segments, visibleWidth(SEP.text), 0);
      const separatorWidth = visibleWidth(inlineGroups.length === 0 ? CELL_SEP.text : SEP.text);
      if (l1.length === 0 || width + separatorWidth + groupWidth > columns) continue;
      inlineGroups.push(group);
      width += separatorWidth + groupWidth;
    }
    const inlineIds = new Set(inlineGroups.map((group) => group.id));
    return {
      inline: inlineGroups.flatMap((group) => group.segments),
      remaining: groups.filter((group) => !inlineIds.has(group.id)),
    };
  };

  const wrapSoftGroups = (groups: readonly SoftGroup[]): Segment[][] => {
    const rows: Segment[][] = [];
    let pending: Segment[] = [];
    const flush = (): void => {
      const row = fitSegments(pending, columns, SEP.text);
      if (row.length > 0) rows.push(row);
      pending = [];
    };
    for (const group of groups) {
      if (group.id === "usage") {
        if (pending.length > 0) flush();
        for (const segment of group.segments) rows.push([segment]);
      } else {
        pending.push(...group.segments);
      }
    }
    if (pending.length > 0) flush();
    return rows;
  };

  const fullPack = packSoft(buildSoftGroups(columns < COMPACT_COLUMNS));
  let selectedPack = fullPack;
  let softRows = wrapSoftGroups(fullPack.remaining);
  if (columns >= COMPACT_COLUMNS && softRows.length > 1) {
    const compactPack = packSoft(buildSoftGroups(true));
    const compactRows = wrapSoftGroups(compactPack.remaining);
    if (compactRows.length < softRows.length) {
      selectedPack = compactPack;
      softRows = compactRows;
    }
  }
  if (selectedPack.inline.length > 0) {
    const last = l1.length - 1;
    l1[last] = [...(l1[last] ?? []), { ...CELL_SEP }, ...joinSoft(selectedPack.inline)];
  }

  // separator rule between an open Convention-A board and the footer, so the
  // board's last row doesn't visually run into the statusline (core `rule`).
  const ruleRow: Span[][] =
    state.overlayOpen === true && columns > 0
      ? [[{ color: "dim", text: rule()(columns)[0] ?? "" }]]
      : [];

  const l2 = softRows.map((row) => truncateSpans(joinSoft(row), columns));

  // An order can list only line-1 ids or only line-2 ids; a line with no
  // segments is left out rather than reserving a blank footer row.
  const body: Span[][] = [];
  body.push(...l1, ...l2);
  const warn = warningsRow(state);
  if (warn.length > 0) body.push(warn);
  // The rule only separates a board from the footer, so it needs a footer.
  return body.length === 0 ? [] : [...ruleRow, ...body];
}

function renderNarrowHud(state: HudState, columns: number): Span[][] {
  const context =
    state.contextPercent === undefined
      ? `${ICONS.profile} ${state.profile}`
      : `${ICONS.context} ${Math.round(state.contextPercent)}%${
          state.contextWindow === undefined ? "" : ` ${formatTokens(state.contextWindow)}`
        }`;
  const modelWidth = Math.max(1, columns - visibleWidth(CELL_SEP.text) - visibleWidth(context));
  const model = truncateToWidth(state.modelName, modelWidth, "…");
  return [
    [
      { color: "accent", text: model, action: "model" },
      { ...CELL_SEP },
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
