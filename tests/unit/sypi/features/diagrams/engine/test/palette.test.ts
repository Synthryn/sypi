import { describe, expect, it } from "vitest";
import { blend } from "../../../../../../../packages/plugin-sdk/src/draw/hex.ts";
import { palette } from "../../../../../../../apps/sypi/src/features/diagrams/engine/palette.ts";
import { paletteOf, themeOf } from "./helpers.ts";

describe("palette", () => {
  it("is the active theme's colours, dark or light", () => {
    const dark = paletteOf("synthryn");
    const light = paletteOf("paper");
    expect([dark.scheme, light.scheme]).toEqual(["dark", "light"]);
    expect(dark.canvas).toBe(themeOf("synthryn").colors.canvas);
    expect(light.canvas).not.toBe(dark.canvas);
    expect(light.accent).toBe(themeOf("paper").colors.accent);
  });

  it("flattens a translucent role over the canvas", () => {
    const theme = themeOf("synthryn");
    const veiled = { ...theme, colors: { ...theme.colors, border: "#ffffff80" } };
    expect(palette(veiled).border).toBe(blend("#ffffff80", theme.colors.canvas));
    expect(palette(veiled).border).toMatch(/^#[0-9a-f]{6}$/u);
  });

  it("blends a translucent colour over an opaque one", () => {
    expect(blend("#ffffff80", "#000000")).toBe("#808080");
  });
});
