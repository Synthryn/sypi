import { describe, expect, it } from "vitest";
import { chart } from "../src/chart.ts";
import { compare } from "../src/compare.ts";
import { DEFAULTS } from "../src/config.ts";
import type { Result } from "../src/parse.ts";
import { decode } from "../../profiler/test/png.ts";

const base: Result[] = [
  { name: "parse", meanNs: 1000 },
  { name: "render", meanNs: 1000 },
];
const now: Result[] = [
  { name: "parse", meanNs: 1500 },
  { name: "render", meanNs: 500 },
];
const rows = compare(now, base, 5);

/** The set of pixel colours on one row of bars, so a bar's colour can be found without knowing its x. */
const colours = (png: Buffer, y: number) => {
  const picture = decode(png);
  const seen = new Set<string>();
  for (let x = 0; x < picture.width; x += 1) seen.add(picture.pixel(x, y).join());
  return seen;
};
const RED = [0xe5, 0x53, 0x4b, 255].join();
const GREEN = [0x3f, 0xb9, 0x50, 255].join();

describe("chart", () => {
  it("is a PNG as wide as the setting, in the theme's canvas colour", () => {
    const { png, width } = chart(now, rows, "x", DEFAULTS);
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect(width).toBe(DEFAULTS.chartWidth);
    expect(decode(png).pixel(0, 0)).toEqual([0x19, 0x19, 0x19, 255]);
    const light = chart(now, rows, "x", { ...DEFAULTS, chartTheme: "light", chartWidth: 600 });
    expect(decode(light.png).pixel(0, 0)).toEqual([0xf5, 0xf2, 0xec, 255]);
    expect(light.width).toBe(600);
  });

  it("draws a regression in red and an improvement in green, one bar row each", () => {
    const { png } = chart(now, rows, "x", DEFAULTS);
    const first = 30 + DEFAULTS.barHeight / 2;
    const second = first + DEFAULTS.barHeight + 6;
    // the compared rows come regressions first
    expect(colours(png, first).has(RED)).toBe(true);
    expect(colours(png, first).has(GREEN)).toBe(false);
    expect(colours(png, second).has(GREEN)).toBe(true);
  });

  it("follows the bar height setting and draws plain bars without a comparison", () => {
    const small = chart(now, undefined, "x", DEFAULTS);
    const tall = chart(now, undefined, "x", { ...DEFAULTS, barHeight: 30 });
    expect(tall.height).toBeGreaterThan(small.height);
    expect(colours(small.png, 30 + DEFAULTS.barHeight / 2).has(RED)).toBe(false);
  });

  it("says so when there is nothing to compare", () => {
    expect(chart([], compare([], [], 5), "x", DEFAULTS).height).toBeGreaterThan(30);
  });
});
