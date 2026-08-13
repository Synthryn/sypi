import type { RgbColor } from "@synthryn/sypi-tui";
import type { Theme } from "./theme-model.ts";

const DEFAULT_BACKGROUND = "\x1b[49m";

export function isWindowsTerminal(environment: NodeJS.ProcessEnv = process.env): boolean {
  const session = environment["WT_SESSION"];
  return session !== undefined && session !== "";
}

export function terminalCanvasBackgroundColor(
  currentTheme: Theme,
  environment: NodeJS.ProcessEnv = process.env,
): RgbColor | undefined {
  return isWindowsTerminal(environment) ? undefined : currentTheme.getBgRgb("canvasBg");
}

/** Windows Terminal paints its configured padding outside the VT cell grid. */
export function paintTerminalCanvas(
  currentTheme: Theme,
  line: string,
  width: number,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const painted = currentTheme.surface("canvasBg", line, width);
  if (!isWindowsTerminal(environment)) return painted;
  const canvas = currentTheme.getBgAnsi("canvasBg");
  return canvas === "" ? painted : painted.replaceAll(canvas, DEFAULT_BACKGROUND);
}
