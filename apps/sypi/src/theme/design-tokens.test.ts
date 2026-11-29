import { describe, expect, it } from "vitest";
import { BUILTIN_ICON_PACKS } from "./icons/packs.ts";
import { parseThemeSpec } from "./spec.ts";
import { BASE_DESIGN, ICON_IDS } from "./tokens.ts";

const UI_ICONS = [
  "send",
  "stop",
  "menu",
  "panels",
  "settings",
  "close",
  "search",
  "attach",
  "mode",
  "more",
] as const;

describe("the kit's icons", () => {
  it("are theme icons with a glyph each", () => {
    for (const id of UI_ICONS) {
      expect(ICON_IDS).toContain(id);
      expect(BASE_DESIGN.icons[id]).not.toBe("");
    }
  });

  it("are drawn in plain ASCII by the ascii pack, and by every full pack", () => {
    for (const pack of BUILTIN_ICON_PACKS.filter((p) =>
      ["ascii", "nerd-font", "emoji"].includes(p.id),
    )) {
      for (const id of UI_ICONS) expect(pack.icons[id], `${pack.id} ${id}`).toBeTruthy();
    }
    const ascii = BUILTIN_ICON_PACKS.find((pack) => pack.id === "ascii");
    expect(UI_ICONS.map((id) => ascii?.icons[id]).join("")).toMatch(/^[\x20-\x7e]{10,}$/u);
  });
});

describe("the type roles and motion sizes", () => {
  it("can be overridden by a theme file", () => {
    const parsed = parseThemeSpec({
      id: "roomy",
      name: "Roomy",
      typography: { footnote: "text-xs text-subtle", headline: "text-xl font-bold" },
      motion: { micro: 80, standard: 160, large: 300 },
    });
    expect("spec" in parsed).toBe(true);
  });

  it("refuse a role or size nobody defines", () => {
    const parsed = parseThemeSpec({ id: "bad", name: "Bad", motion: { huge: 1 } });
    expect("problems" in parsed && parsed.problems.join()).toContain("motion.huge");
  });
});
