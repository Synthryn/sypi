import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

describe("the default bundle icons", () => {
  // A colour emoji ignores the theme's ink: white on a light theme's tile it is near invisible.
  it("are none that a font draws as a colour emoji", () => {
    const glyphs = Object.entries(testConfig().onboarding.text).filter(([key]) =>
      key.startsWith("bundleIcon"),
    );
    expect(glyphs.length).toBeGreaterThan(10);
    for (const [key, glyph] of glyphs)
      expect(/\p{Emoji_Presentation}|\u2601|\u2600/u.test(glyph), key).toBe(false);
  });
});
