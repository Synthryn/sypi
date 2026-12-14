import type { SypiConfig } from "../config/schema.ts";

/** Classes whose numbers come from layout settings; the build precompiles those of the defaults. */
export const transcriptClass = (rows: number): string =>
  `flex flex-col flex-1 overflow-hidden min-h-[${rows}rem]`;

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
    transcriptClass(layout.minTranscriptRows),
    cappedClass(1, layout.todoMaxRows),
    cappedClass(1, layout.dockMaxRows),
    cappedClass(askMinRows, askMaxRows, false, true),
    cappedClass(1, pluginMaxRows, false),
    ...Array.from({ length: Math.max(0, pluginMaxRows - 3) }, (_, i) =>
      cappedClass(1, i + 3, false),
    ),
    cappedClass(layout.dockMinRows, layout.dockMaxRows, false, true),
    sidebarClass(layout.leftSidebarWidth, "left"),
    sidebarClass(layout.rightSidebarWidth, "right"),
  ];
}
