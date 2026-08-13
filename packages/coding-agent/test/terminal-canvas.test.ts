import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadThemeFromPath } from "../src/modes/interactive/theme/theme.ts";
import {
  isWindowsTerminal,
  paintTerminalCanvas,
  terminalCanvasBackgroundColor,
} from "../src/modes/interactive/theme/terminal-canvas.ts";

const THEME_PATH = fileURLToPath(
  new URL("../src/modes/interactive/theme/dark.json", import.meta.url),
);

describe("terminal canvas", () => {
  const currentTheme = loadThemeFromPath(THEME_PATH, "truecolor");

  it("recognizes non-empty Windows Terminal sessions", () => {
    expect(isWindowsTerminal({ WT_SESSION: "session" })).toBe(true);
    expect(isWindowsTerminal({ WT_SESSION: "" })).toBe(false);
    expect(isWindowsTerminal({})).toBe(false);
  });

  it("uses the Windows Terminal profile background across its padded viewport", () => {
    const canvas = currentTheme.getBgAnsi("canvasBg");
    const rendered = paintTerminalCanvas(currentTheme, "content", 12, {
      WT_SESSION: "session",
    });

    expect(rendered).not.toContain(canvas);
    expect(rendered).toContain("\x1b[49m");
    expect(terminalCanvasBackgroundColor(currentTheme, { WT_SESSION: "session" })).toBeUndefined();
  });

  it("preserves the authored canvas in terminals that support dynamic backgrounds", () => {
    const canvas = currentTheme.getBgAnsi("canvasBg");
    const rendered = paintTerminalCanvas(currentTheme, "content", 12, {});

    expect(rendered).toContain(canvas);
    expect(terminalCanvasBackgroundColor(currentTheme, {})).toEqual({ r: 21, g: 18, b: 31 });
  });
});
