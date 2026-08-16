import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadThemeFromPath } from "../src/modes/interactive/theme/theme.ts";
import { paintTerminalCanvas } from "../src/modes/interactive/theme/terminal-canvas.ts";

const THEME_PATH = fileURLToPath(
  new URL("../src/modes/interactive/theme/dark.json", import.meta.url),
);

describe("terminal canvas", () => {
  const currentTheme = loadThemeFromPath(THEME_PATH, "truecolor");

  it("uses the terminal default background for the base canvas", () => {
    const canvas = currentTheme.getBgAnsi("canvasBg");
    const rendered = paintTerminalCanvas(currentTheme, "content", 12);

    expect(rendered).not.toContain(canvas);
    expect(rendered).toContain("\x1b[49m");
    expect(rendered).toContain("content     ");
  });
});
