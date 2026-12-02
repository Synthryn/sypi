import { describe, expect, it } from "vitest";
import { parseHex } from "../../../../../../apps/sypi/src/theme/color.ts";
import { buildCatalog } from "../../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { Theme } from "../../../../../../apps/sypi/src/theme/tokens.ts";
import {
  dotsOf,
  parseAnsi,
  toRuns,
} from "../../../../../../apps/sypi/src/features/hero/art/ansi.ts";
import { toBraille } from "../../../../../../apps/sypi/src/features/hero/art/braille.ts";
import { loadMountain } from "../../../../../../apps/sypi/src/features/hero/art/load.ts";
import {
  decodeIndexed,
  encodeIndexed,
} from "../../../../../../apps/sypi/src/features/hero/art/png.ts";
import { recolour } from "../../../../../../apps/sypi/src/features/hero/art/tint.ts";

const catalog = buildCatalog(builtinThemes());
const theme = (id: string): Theme => {
  const found = catalog.get(id);
  if (found === undefined) throw new Error(`no theme ${id}`);
  return found;
};

/** How many palette entries are fully opaque. */
const solid = (picture: { readonly palette: Uint8Array }): number =>
  picture.palette.filter((value, at) => at % 4 === 3 && value === 255).length;

/** How many runs carry a colour: the lit part of the art. */
const lit = (lines: readonly (readonly { readonly color: string | undefined }[])[]): number =>
  lines.flat().filter((run) => run.color !== undefined).length;

describe("indexed PNG", () => {
  it("reads back what it wrote, unfiltered or filtered", async () => {
    const { drawing } = await loadMountain();
    const again = decodeIndexed(Buffer.from(encodeIndexed(drawing), "base64"));
    expect(again.width).toBe(drawing.width);
    expect(again.height).toBe(drawing.height);
    expect(Buffer.from(again.pixels).equals(Buffer.from(drawing.pixels))).toBe(true);
    expect(Buffer.from(again.palette).equals(Buffer.from(drawing.palette))).toBe(true);
  });

  it("refuses what is not an 8-bit indexed PNG", () => {
    expect(() => decodeIndexed(Buffer.from("not a png"))).toThrow("not a PNG");
  });
});

describe("recolouring the drawing", () => {
  it("takes the sun from the accent of the theme", async () => {
    const { drawing } = await loadMountain();
    const dark = recolour(drawing, "theme", theme("synthryn"));
    const light = recolour(drawing, "theme", theme("paper"));
    expect(Buffer.from(dark.palette).equals(Buffer.from(light.palette))).toBe(false);
    const accent = parseHex(theme("paper").colors.accent);
    const suns = Array.from({ length: light.palette.length / 4 }, (_, at) => at).filter(
      (at) =>
        Math.abs((light.palette[at * 4] ?? 0) - accent.r) < 40 &&
        Math.abs((light.palette[at * 4 + 1] ?? 0) - accent.g) < 40,
    );
    expect(suns.length).toBeGreaterThan(0);
  });

  it("keeps the drawn colours when asked, and changes with the tint", async () => {
    const { drawing } = await loadMountain();
    const original = recolour(drawing, "original", theme("synthryn"));
    expect(Buffer.from(original.palette).equals(Buffer.from(drawing.palette))).toBe(true);
    const mono = recolour(drawing, "mono", theme("synthryn"));
    expect(
      Buffer.from(mono.palette).equals(
        Buffer.from(recolour(drawing, "theme", theme("synthryn")).palette),
      ),
    ).toBe(false);
  });

  it("scales opacity and leaves the body out without fill", async () => {
    const { drawing } = await loadMountain();
    const half = recolour(drawing, "theme", theme("synthryn"), {
      opacity: 0.5,
    });
    const loudest = Math.max(
      ...Array.from({ length: half.palette.length / 4 }, (_, at) => half.palette[at * 4 + 3] ?? 0),
    );
    expect(loudest).toBeLessThanOrEqual(128);
    const bare = recolour(drawing, "theme", theme("synthryn"), { fill: false });
    expect(solid(bare)).toBeLessThan(solid(recolour(drawing, "theme", theme("synthryn"))));
  });
});

describe("braille art", () => {
  it("reads truecolor text into cells and back into runs", () => {
    const cells = parseAnsi("\u001b[38;2;10;20;30m\u28ff\u2800\u001b[0m\u2801\n");
    expect(cells).toHaveLength(1);
    expect(cells[0]?.map((cell) => cell.color)).toEqual(["#0a141e", "#0a141e", undefined]);
    expect(toRuns(cells)[0]).toEqual([
      { text: "\u28ff\u2800", color: "#0a141e" },
      { text: "\u2801", color: undefined },
    ]);
  });

  it("scales a dot picture to the size asked and keeps the shape", async () => {
    const { dots } = await loadMountain();
    const native = toBraille(dots, {
      columns: dots.width / 2,
      rows: dots.height / 4,
      tint: "theme",
      theme: theme("synthryn"),
      threshold: 0.3,
    });
    expect(native).toHaveLength(20);
    const small = toBraille(dots, {
      columns: 40,
      rows: 7,
      tint: "theme",
      theme: theme("synthryn"),
      threshold: 0.3,
    });
    expect(small).toHaveLength(7);
    expect(small.every((runs) => runs.map((run) => run.text).join("").length === 40)).toBe(true);
    expect(lit(small)).toBeGreaterThan(20);
  });

  it("raises fewer dots as the threshold rises", async () => {
    const { dots } = await loadMountain();
    const count = (threshold: number) =>
      toBraille(dots, {
        columns: 60,
        rows: 10,
        tint: "theme",
        theme: theme("synthryn"),
        threshold,
      })
        .flat()
        .map((run) => run.text.replaceAll("\u2800", "").length)
        .reduce((a, b) => a + b, 0);
    expect(count(0.8)).toBeLessThan(count(0.1));
  });

  it("recolours the cells for the theme", async () => {
    const { dots } = await loadMountain();
    const colours = (id: string) =>
      new Set(
        toBraille(dots, {
          columns: 60,
          rows: 10,
          tint: "theme",
          theme: theme(id),
          threshold: 0.3,
        })
          .flat()
          .map((run) => run.color),
      );
    expect(colours("paper")).not.toEqual(colours("synthryn"));
  });

  it("holds a single dot as one pixel", () => {
    const one = dotsOf(parseAnsi("\u2801"));
    expect(one.width).toBe(2);
    expect(one.height).toBe(4);
    expect(one.pixels.filter((value) => value !== 0)).toHaveLength(1);
  });
});
