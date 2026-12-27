import { describe, expect, it } from "vitest";
import { colorVisionTheme, highContrastTheme } from "../../../../apps/sypi/src/theme/appearance.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { ColorRole, Theme } from "../../../../apps/sypi/src/theme/tokens.ts";

const { themes } = buildCatalog(builtinThemes());

const STATUS = ["success", "warning", "danger", "info"] as const;
const SOFT = STATUS.map((role) => `${role}Soft` as const);
const LAYERS = ["canvas", "surface", "raised", "overlay"] as const;

// WCAG 2.x, written here so a mistake in the product's colour maths cannot hide itself.
const channels = (hex: string): number[] =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const over = (color: string, ground: string): string => {
  const alpha = color.length === 9 ? Number.parseInt(color.slice(7), 16) / 255 : 1;
  const below = channels(ground);
  const mixed = channels(color).map((v, i) =>
    Math.round((below[i] as number) * (1 - alpha) + v * alpha),
  );
  return `#${mixed.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
};
const linear = (v: number): number =>
  v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const luminance = (hex: string): number => {
  const [r, g, b] = channels(hex).map(linear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (theme: Theme, text: ColorRole, ground: ColorRole): number => {
  const flat = (role: ColorRole) => over(theme.colors[role], theme.colors.canvas);
  const [a, b] = [luminance(flat(text)), luminance(flat(ground))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

const short = (
  theme: Theme,
  pairs: readonly (readonly [ColorRole, ColorRole])[],
  minimum: number,
): string[] =>
  pairs
    .filter(([text, ground]) => ratio(theme, text, ground) < minimum)
    .map(
      ([text, ground]) =>
        `${theme.id}: ${text} on ${ground} ${ratio(theme, text, ground).toFixed(2)}`,
    );

// Every text pair the views draw: AX2's audited list.
const AUDITED: readonly (readonly [ColorRole, ColorRole])[] = [
  ...(["ink", "subtle", ...STATUS] as const).flatMap((text) =>
    LAYERS.map((ground) => [text, ground] as const),
  ),
  ["onAccent", "accent"],
  ["accent", "canvas"],
  ["accent", "surface"],
  ["ink", "selected"],
  ["subtle", "selected"],
  ...STATUS.flatMap((role) => [["ink", `${role}Soft`] as const, [role, `${role}Soft`] as const]),
];

// Simulated colour vision (Machado 2009, severity 1) and CIE76 distance, as in the AX2 audit.
const SEEN = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
} as const;
const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
const lab = (hex: string, matrix: readonly (readonly number[])[]): number[] => {
  const rgb = channels(hex).map(linear);
  const [r, g, b] = matrix.map((row) =>
    Math.min(
      1,
      Math.max(
        0,
        row.reduce((sum, k, i) => sum + k * (rgb[i] as number), 0),
      ),
    ),
  ) as [number, number, number];
  const x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
  const y = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
  const z = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};

describe.each(["deuteranopia", "protanopia", "tritanopia"] as const)(
  "colour vision %s",
  (vision) => {
    const shown = themes.map((theme) => colorVisionTheme(theme, vision));

    it("keeps every audited text pair of every theme at 4.5:1", () => {
      expect(shown.length).toBeGreaterThan(60);
      expect(shown.flatMap((theme) => short(theme, AUDITED, 4.5))).toEqual([]);
    });

    it("keeps the status colours apart for that kind of sight", () => {
      const close = shown.flatMap((theme) =>
        STATUS.flatMap((a, i) =>
          STATUS.slice(i + 1).flatMap((b) => {
            const one = lab(theme.colors[a], SEEN[vision]);
            const two = lab(theme.colors[b], SEEN[vision]);
            const distance = Math.hypot(...one.map((v, at) => v - (two[at] as number)));
            return distance > 20 ? [] : [`${theme.id}: ${a}/${b} ${distance.toFixed(1)}`];
          }),
        ),
      );
      expect(close).toEqual([]);
    });
  },
);

describe.each([4, 7, 12])("high contrast at %i:1", (minimum) => {
  const grounds = [...LAYERS, "selected", ...SOFT] as const;
  const pairs: (readonly [ColorRole, ColorRole])[] = [
    ...(["ink", "subtle", "accent", "placeholder", ...STATUS] as const).flatMap((text) =>
      grounds.map((ground) => [text, ground] as const),
    ),
    ["onAccent", "accent"],
  ];

  it.each(["off", "deuteranopia", "protanopia", "tritanopia"] as const)(
    "leaves no text or placeholder below it, colour vision %s",
    (vision) => {
      expect(
        themes.flatMap((theme) => {
          const seen = vision === "off" ? theme : colorVisionTheme(theme, vision);
          return short(highContrastTheme(seen, minimum), pairs, minimum);
        }),
      ).toEqual([]);
    },
  );
});
