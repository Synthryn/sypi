import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { flameGraph } from "../src/flame.ts";
import { parseProfile } from "../src/parse.ts";
import { COLLAPSED } from "./fixtures.ts";
import { decode } from "./png.ts";

const profile = parseProfile(Buffer.from(COLLAPSED), { idle: false });

const centre = (height: number, depth: number, rowH = DEFAULTS.flameRowHeight) =>
  height - 4 - (depth + 1) * rowH + rowH / 2;

describe("flame graph", () => {
  it("is a PNG as wide as the setting, painted in the theme's canvas colour", () => {
    const { png, width, height } = flameGraph(profile, "app.py", DEFAULTS);
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    const picture = decode(png);
    expect([picture.width, picture.height]).toEqual([width, height]);
    expect(width).toBe(DEFAULTS.flameWidth);
    expect(picture.pixel(0, 0)).toEqual([0x19, 0x19, 0x19, 255]);
    expect(
      decode(flameGraph(profile, "app.py", { ...DEFAULTS, flameTheme: "light" }).png).pixel(0, 0),
    ).toEqual([0xf5, 0xf2, 0xec, 255]);
  });

  it("follows the width and row height settings", () => {
    const wide = flameGraph(profile, "x", { ...DEFAULTS, flameWidth: 900 });
    const tall = flameGraph(profile, "x", { ...DEFAULTS, flameRowHeight: 30 });
    expect(wide.width).toBe(900);
    expect(tall.height).toBeGreaterThan(flameGraph(profile, "x", DEFAULTS).height);
  });

  it("draws the entry point across the whole bottom row and a hot function as a coloured box", () => {
    const { png, height } = flameGraph(profile, "x", DEFAULTS);
    const picture = decode(png);
    const canvas = picture.pixel(0, 0);
    expect(picture.pixel(DEFAULTS.flameWidth - 3, centre(height, 0))).not.toEqual(canvas);
    // work is the widest leaf: depth 3 (all, <module>, run, work), left aligned.
    expect(picture.pixel(40, centre(height, 3))).not.toEqual(canvas);
  });

  it("leaves out boxes narrower than the minimum", () => {
    const options = { ...DEFAULTS, flameWidth: 400 };
    // wait is 20% of 400 px, drawn right after work at depth 3.
    const drawn = (flameMinBox: number) => {
      const { png, height } = flameGraph(profile, "x", { ...options, flameMinBox });
      const picture = decode(png);
      return picture.pixel(280, centre(height, 3)).join() !== picture.pixel(0, 0).join();
    };
    expect(drawn(1)).toBe(true);
    expect(drawn(100)).toBe(false);
  });
});
