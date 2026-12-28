import { describe, expect, it } from "vitest";
import { colorVisionTheme } from "../../../../apps/sypi/src/theme/appearance.ts";
import { contrast, flatten } from "../../../../apps/sypi/src/theme/color.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { Theme } from "../../../../apps/sypi/src/theme/tokens.ts";

const faint = ({ id, colors }: Theme): string[] =>
  (["canvas", "surface", "raised", "overlay"] as const).flatMap((role) => {
    const ground = flatten(colors[role], colors.canvas);
    const ratio = contrast(flatten(colors.placeholder, ground), ground);
    return ratio >= 4.5 ? [] : [`${id} on ${role}: ${ratio.toFixed(2)}`];
  });

describe("placeholder text", () => {
  const { themes } = buildCatalog(builtinThemes());

  it.each(["off", "deuteranopia", "protanopia", "tritanopia"] as const)(
    "reaches 4.5:1 in every theme, colour vision %s",
    (vision) => {
      expect(themes.length).toBeGreaterThan(60);
      expect(
        themes.flatMap((theme) =>
          faint(vision === "off" ? theme : colorVisionTheme(theme, vision)),
        ),
      ).toEqual([]);
    },
  );
});
