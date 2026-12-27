import { describe, expect, it } from "vitest";
import { contrast } from "../../../../apps/sypi/src/theme/color.ts";
import {
  auditContrast,
  MINIMUM_LAYER_STEP,
  resolveTheme,
} from "../../../../apps/sypi/src/theme/derive.ts";
import { terminalTheme } from "../../../../apps/sypi/src/theme/terminal.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { ThemeSpec } from "../../../../apps/sypi/src/theme/tokens.ts";

const resolve = (spec: ThemeSpec) =>
  resolveTheme(spec.id, new Map([...builtinThemes(), spec].map((known) => [known.id, known])));
const palette = (...first: string[]) => [
  ...first,
  ...Array<string>(16 - first.length).fill("#777777"),
];

// The published colours of common terminal schemes, black to cyan.
const TERMINALS = [
  [
    "xterm",
    "#000000",
    "#ffffff",
    ["#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd"],
  ],
  [
    "Solarized Dark",
    "#002b36",
    "#839496",
    ["#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198"],
  ],
  [
    "Solarized Light",
    "#fdf6e3",
    "#657b83",
    ["#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198"],
  ],
  [
    "black on white",
    "#ffffff",
    "#000000",
    ["#000000", "#c23621", "#25bc24", "#adad27", "#492ee1", "#d338d3", "#33bbc8"],
  ],
  [
    "Dracula",
    "#282a36",
    "#f8f8f2",
    ["#21222c", "#ff5555", "#50fa7b", "#f1fa8c", "#bd93f9", "#ff79c6", "#8be9fd"],
  ],
] as const;

describe("the Terminal theme's colours", () => {
  it.each(TERMINALS)(
    "%s: keeps the background and stays readable",
    (_name, background, foreground, ansi) => {
      const { colors } = resolve(
        terminalTheme({ background, foreground, palette: palette(...ansi) }),
      );
      expect(colors.canvas).toBe(background);
      expect(
        auditContrast(
          resolve(terminalTheme({ background, foreground, palette: palette(...ansi) })),
        ),
      ).toEqual([]);
      expect(contrast(colors.surface, colors.canvas)).toBeGreaterThanOrEqual(MINIMUM_LAYER_STEP);
      expect(contrast(colors.raised, colors.surface)).toBeGreaterThanOrEqual(MINIMUM_LAYER_STEP);
      expect(contrast(colors.selected, colors.raised)).toBeGreaterThan(1.05);
      for (const ground of [colors.canvas, colors.surface, colors.raised])
        expect(contrast(colors.focus, ground)).toBeGreaterThanOrEqual(3);
    },
  );

  it("uses a readable terminal colour exactly as the terminal has it", () => {
    const { colors } = resolve(
      terminalTheme({
        background: "#282a36",
        foreground: "#f8f8f2",
        palette: palette(
          "#21222c",
          "#ff9999",
          "#50fa7b",
          "#f1fa8c",
          "#cfb2ff",
          "#ff79c6",
          "#8be9fd",
        ),
      }),
    );
    expect(colors).toMatchObject({
      ink: "#f8f8f2",
      success: "#50fa7b",
      warning: "#f1fa8c",
      accent: "#cfb2ff",
      info: "#8be9fd",
    });
  });

  it.each([
    ["no answer", null],
    ["no background", { foreground: "#ffffff", background: null, palette: palette() }],
    ["a mid grey background", { foreground: "#ffffff", background: "#777777", palette: palette() }],
  ])("keeps the default look for %s", (_name, answer) => {
    expect(resolve(terminalTheme(answer)).colors).toEqual(
      resolve(builtinThemes()[0] as ThemeSpec).colors,
    );
  });
});
