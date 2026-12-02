import { describe, expect, it, vi } from "vitest";
import { buildCatalog } from "../../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { Theme } from "../../../../../../apps/sypi/src/theme/tokens.ts";
import type { Indexed } from "../../../../../../apps/sypi/src/features/hero/art/png.ts";
import { toBraille } from "../../../../../../apps/sypi/src/features/hero/art/braille.ts";
import { loadMountain } from "../../../../../../apps/sypi/src/features/hero/art/load.ts";
import { crescent, findDisc } from "../../../../../../apps/sypi/src/features/hero/art/moon.ts";
import { classify, recolour } from "../../../../../../apps/sypi/src/features/hero/art/tint.ts";
import {
  celestialAt,
  FALLBACK_ZONE,
  skyZone,
} from "../../../../../../apps/sypi/src/features/hero/art/sky.ts";

const catalog = buildCatalog(builtinThemes());
const theme = (id: string): Theme => {
  const found = catalog.get(id);
  if (found === undefined) throw new Error(`no theme ${id}`);
  return found;
};

/** Pixels of the sun's colour that show. */
const count = (p: Indexed): number =>
  p.pixels.filter((v) => classify(p.palette, v).role === "sun" && (p.palette[v * 4 + 3] ?? 0) > 0)
    .length;
const flat = (lines: ReturnType<typeof toBraille>): string =>
  lines.map((runs) => runs.map((run) => run.text).join("")).join("\n");

describe("the moon", () => {
  it("finds the disc and takes a bite out of it, in the drawing and in the braille dots", async () => {
    const { drawing, dots } = await loadMountain();
    for (const picture of [drawing, dots]) {
      const disc = findDisc(picture);
      expect(disc?.r).toBeGreaterThan(10);
      const moon = crescent(picture);
      expect(count(moon)).toBeLessThan(count(picture) * 0.7);
      expect(count(moon)).toBeGreaterThan(count(picture) * 0.1);
      expect(picture.pixels.length).toBe(moon.pixels.length);
    }
  });

  it("draws a pale moon, not the accent, and a different braille than the sun", async () => {
    const { drawing, dots } = await loadMountain();
    const dark = theme("synthryn");
    const sun = recolour(drawing, "theme", dark);
    const moon = recolour(crescent(drawing), "theme", dark, { sky: "moon" });
    expect(Buffer.from(moon.pixels).equals(Buffer.from(sun.pixels))).toBe(false);
    expect(Buffer.from(moon.palette).equals(Buffer.from(sun.palette))).toBe(false);
    const options = {
      columns: 60,
      rows: 10,
      tint: "theme",
      theme: dark,
      threshold: 0.3,
    } as const;
    const sunCells = toBraille(dots, options);
    const moonCells = toBraille(crescent(dots), { ...options, sky: "moon" });
    expect(flat(moonCells)).not.toBe(flat(sunCells));
    const accent = dark.colors.accent;
    expect(moonCells.flat().some((run) => run.color === accent)).toBe(false);
  });
});

// 2026-06-01 in Paris is UTC+2.
const at = (hourParis: number): Date => new Date(Date.UTC(2026, 5, 1, hourParis - 2, 30));

describe("day and night", () => {
  const sky = {
    celestial: "auto",
    timeZone: "Europe/Paris",
    nightStartHour: 19,
    nightEndHour: 6,
  } as const;
  it("flips at the night's edges in the zone", () => {
    expect(celestialAt(sky, at(5))).toBe("moon");
    expect(celestialAt(sky, at(6))).toBe("sun");
    expect(celestialAt(sky, at(18))).toBe("sun");
    expect(celestialAt(sky, at(19))).toBe("moon");
    expect(celestialAt(sky, at(23))).toBe("moon");
    expect(celestialAt(sky, at(0))).toBe("moon");
  });

  it("follows a night that does not cross midnight, and a forced body", () => {
    const day = { ...sky, nightStartHour: 1, nightEndHour: 4 };
    expect(celestialAt(day, at(2))).toBe("moon");
    expect(celestialAt(day, at(12))).toBe("sun");
    expect(celestialAt({ ...sky, celestial: "moon" }, at(12))).toBe("moon");
    expect(celestialAt({ ...sky, celestial: "sun" }, at(23))).toBe("sun");
  });

  it("falls back to the machine zone, then to New York, when the zone is invalid", () => {
    expect(skyZone("Europe/Paris")).toBe("Europe/Paris");
    const machine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(skyZone("Not/AZone")).toBe(machine);
    const tz = process.env["TZ"];
    let spy: { mockRestore: () => void } | undefined;
    try {
      spy = vi
        .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
        .mockReturnValue({ timeZone: "Nowhere/Land" } as never);
      delete process.env["TZ"];
      expect(skyZone("")).toBe(FALLBACK_ZONE);
      // 2026-06-01 02:30 UTC is 22:30 in New York: night.
      expect(celestialAt({ ...sky, timeZone: "bad" }, new Date(Date.UTC(2026, 5, 1, 2, 30)))).toBe(
        "moon",
      );
      expect(celestialAt({ ...sky, timeZone: "bad" }, new Date(Date.UTC(2026, 5, 1, 16, 0)))).toBe(
        "sun",
      );
    } finally {
      spy?.mockRestore();
      if (tz !== undefined) process.env["TZ"] = tz;
    }
  });
});
