import type { SypiConfig } from "../config/schema.ts";

/** Classes whose numbers come from layout settings; the build precompiles those of the defaults. */
export const transcriptClass = (rows: number): string => `flex flex-col flex-1 min-h-[${rows}rem]`;

/** A panel that keeps `min` rows and grows to `max` rows before it scrolls. */
export const cappedClass = (min: number, max: number): string =>
  `flex flex-col shrink min-h-[${min}rem] empty:min-h-0 overflow-y-auto max-h-[${max}rem]`;

export const sidebarClass = (width: number): string =>
  `flex flex-col shrink-0 min-h-0 overflow-y-auto border-border bg-surface w-[${width}ch]`;

/** Every class string the shell derives from `layout` and the question card's height. */
export function layoutClasses(layout: SypiConfig["layout"], askMaxRows: number): string[] {
  return [
    transcriptClass(layout.minTranscriptRows),
    cappedClass(1, layout.todoMaxRows),
    cappedClass(1, layout.dockMaxRows),
    cappedClass(1, askMaxRows),
    cappedClass(layout.dockMinRows, layout.dockMaxRows),
    sidebarClass(layout.leftSidebarWidth),
    sidebarClass(layout.rightSidebarWidth),
  ];
}
