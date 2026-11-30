import { describe, expect, it } from "vitest";
import { BUILTIN_ICON_PACKS } from "./icons/packs.ts";
import { parseThemeSpec } from "./spec.ts";
import { buildCatalog } from "./registry.ts";
import { builtinThemes } from "./themes/builtin.ts";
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
    const full = BUILTIN_ICON_PACKS.filter((p) => ["ascii", "nerd-font", "emoji"].includes(p.id));
    expect(full.map((p) => p.id).toSorted()).toEqual(["ascii", "emoji", "nerd-font"]);
    for (const pack of full) {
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

/** DESIGN.md states these values; the default themes must equal them. */
describe("the default themes", () => {
  const catalog = buildCatalog(builtinThemes());

  it("are the tokens of DESIGN.md (dark)", () => {
    expect(catalog.get("synthryn")?.colors).toEqual({
      canvas: "#131316",
      surface: "#222227",
      raised: "#2f2f35",
      overlay: "#3a3a41",
      ink: "#ececf0",
      subtle: "#aaaab4",
      border: "#ffffff17",
      accent: "#f16a46",
      onAccent: "#111111",
      selected: "#523a38",
      focus: "#a6a0f5",
      mist: "#ffffff0d",
      success: "#43ba54",
      warning: "#d39b26",
      danger: "#fa827c",
      info: "#5ba8ff",
      successSoft: "#27372d",
      warningSoft: "#3b3327",
      dangerSoft: "#402f33",
      infoSoft: "#2a3545",
    });
  });

  it("are the tokens of DESIGN.md (light)", () => {
    expect(catalog.get("paper")?.colors).toEqual({
      canvas: "#e1dacc",
      surface: "#f0eadf",
      raised: "#ffffff",
      overlay: "#ffffff",
      ink: "#1d1b18",
      subtle: "#5e584f",
      border: "#1d1b181a",
      accent: "#b8482b",
      onAccent: "#ffffff",
      selected: "#eac8bf",
      focus: "#6659b8",
      mist: "#1d1b180d",
      success: "#24692d",
      warning: "#785714",
      danger: "#a23530",
      info: "#325e91",
      successSoft: "#d3d8c6",
      warningSoft: "#dfd5c3",
      dangerSoft: "#e5d1c7",
      infoSoft: "#d5d6d4",
    });
  });

  it("give every theme an overlay layer that carries body text", () => {
    expect(catalog.themes.length).toBeGreaterThan(0);
    for (const theme of catalog.themes) {
      expect(theme.colors.overlay, theme.id).toMatch(/^#[0-9a-f]{6}/u);
    }
  });
});
