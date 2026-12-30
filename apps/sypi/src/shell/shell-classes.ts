import type { SypiConfig } from "../config/schema.ts";
import { dockAir } from "../ui/metrics.ts";

/** Classes whose numbers come from layout settings; the build precompiles those of the defaults. */
export const transcriptClass = (rows: number): string =>
  `flex flex-col flex-1 overflow-hidden min-h-[${rows}rem]`;

/** Header, working line, one transcript row, the composer with its buttons, the status bar. */
export const CHROME_ROWS = 8;

/** The most rows a waiting card may take: the message box and the bars keep theirs. */
export const cardRows = (rows: number): number => Math.max(4, rows - CHROME_ROWS - dockAir(rows));

/** The most rows a waiting card grows to once "Show all" opened it: half the window where its setting is lower. */
export const openedCardRows = (rows: number, max: number): number =>
  Math.max(max, Math.floor(rows / 2));

/** Rows an open sheet needs for its frame, a search field and a few lines. */
const SHEET_ROWS = 14;

/** The most rows a card at the foot of an open sheet may take, its air left out: the sheet keeps what it needs, or half of a short window. */
export const sheetCardRows = (rows: number): number =>
  Math.max(4, Math.max(rows - SHEET_ROWS, Math.floor(rows / 2)) - dockAir(rows));

/** The most rows an approval's card takes: its setting `max`, or its share of the window once `opened`, held to what the window or the sheet it stands in (`inSheet`) can give. */
export const waitingRows = (rows: number, max: number, opened: boolean, inSheet: boolean): number =>
  inSheet
    ? Math.min(max, sheetCardRows(rows))
    : Math.min(opened ? openedCardRows(rows, max) : max, cardRows(rows));

/** Whether `rows` are too few for a card's hints and its framed field beside its answers. */
export const isShortCard = (rows: number): boolean => rows < 12;

/** Whether a waiting card has too few rows for its hints and its framed field beside its answers. */
export const cardIsShort = (rows: number): boolean => isShortCard(rows - CHROME_ROWS);

/** Rows the conversation always keeps: a short window gives them to the message box. */
export const conversationRows = (rows: number, wanted: number): number =>
  Math.min(wanted, rows < 14 ? 0 : rows < 30 ? 1 : wanted);

/** The height of a waiting card's wrapper: its settings, held to what the window can give. */
export const cardClass = (min: number, max: number, rows: number): string =>
  cappedClass(
    Math.min(min, cardRows(rows)),
    Math.min(max, cardRows(rows)) + dockAir(rows),
    false,
    true,
  );

/**
 * A panel that keeps `min` rows and grows to `max` rows before it scrolls. A panel that scrolls
 * its own body (so its buttons stay in reach) passes `scroll` false and is only bounded here. One
 * that `keep`s its height never gives rows back: the others around it yield instead.
 */
export const cappedClass = (min: number, max: number, scroll = true, keep = false): string =>
  `flex flex-col ${keep ? "shrink-0" : "shrink"} min-h-[${min}rem] empty:min-h-0 ${scroll ? "overflow-y-auto" : ""} max-h-[${max}rem]`;

export const sidebarClass = (width: number, side?: "left" | "right"): string => {
  const edge =
    side === "left"
      ? "border-r border-hair"
      : side === "right"
        ? "border-l border-hair"
        : "border-hair";
  return `flex flex-col shrink-0 min-h-0 ${edge} bg-surface w-[${width}ch]`;
};

/**
 * The plugin panel's tallest size: its row setting, held to its share of a short window (a smaller
 * one on a phone). While the keyboard is inside the panel it gets its larger focused share, and on
 * the empty home screen, where no conversation needs the room, its home share if that is larger.
 */
export const panelRows = (
  views: {
    readonly maxRows: number;
    readonly homeShare: number;
    readonly maxShare: number;
    readonly maxSharePhone: number;
    readonly focusShare: number;
    readonly focusSharePhone: number;
  },
  rows: number,
  narrow: boolean,
  focused = false,
  home = false,
): number => {
  const share = narrow ? views.maxSharePhone : views.maxShare;
  const grown = narrow ? views.focusSharePhone : views.focusShare;
  const percent = Math.max(share, focused ? grown : 0, home ? views.homeShare : 0);
  return Math.min(views.maxRows, Math.max(3, Math.floor((rows * percent) / 100)));
};

/** Every class string the shell derives from `layout`, the question card's height, and the plugin panel's at every height a window can give it. */
export function layoutClasses(
  layout: SypiConfig["layout"],
  askMinRows: number,
  askMaxRows: number,
  pluginMaxRows: number,
): string[] {
  return [
    ...new Set(
      [0, 14, 30].map((rows) => transcriptClass(conversationRows(rows, layout.minTranscriptRows))),
    ),
    cappedClass(1, layout.todoMaxRows),
    cappedClass(1, layout.dockMaxRows),
    cappedClass(1, pluginMaxRows, false),
    ...Array.from({ length: Math.max(0, pluginMaxRows - 3) }, (_, i) =>
      cappedClass(1, i + 3, false),
    ),
    // One for each window height, up to the first that gives both cards their full size.
    ...new Set(
      Array.from(
        { length: Math.max(askMaxRows, layout.dockMaxRows) + CHROME_ROWS + 1 },
        (_, rows) => [
          cardClass(askMinRows, askMaxRows, rows),
          cardClass(layout.dockMinRows, layout.dockMaxRows, rows),
        ],
      ).flat(),
    ),
    sidebarClass(layout.leftSidebarWidth, "left"),
    sidebarClass(layout.rightSidebarWidth, "right"),
  ];
}
