import type { Theme } from "./theme-model.ts";

const DEFAULT_BACKGROUND = "\x1b[49m";

/** Keep the base canvas on the terminal default so host-owned margins blend with it. */
export function paintTerminalCanvas(currentTheme: Theme, line: string, width: number): string {
  const painted = currentTheme.surface("canvasBg", line, width);
  const canvas = currentTheme.getBgAnsi("canvasBg");
  return canvas === "" ? painted : painted.replaceAll(canvas, DEFAULT_BACKGROUND);
}
