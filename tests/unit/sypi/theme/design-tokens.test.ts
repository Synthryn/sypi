import { describe, expect, it } from "vitest";
import { BUILTIN_ICON_PACKS } from "../../../../apps/sypi/src/theme/icons/packs.ts";
import { parseThemeSpec } from "../../../../apps/sypi/src/theme/spec.ts";
import { applyOverrides, buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { themeVariables } from "../../../../apps/sypi/src/theme/css.ts";
import { BASE_DESIGN, ICON_IDS } from "../../../../apps/sypi/src/theme/tokens.ts";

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
      canvas: "#1a1a1f",
      surface: "#26262c",
      raised: "#33333b",
      overlay: "#40404a",
      ink: "#f3f3f7",
      subtle: "#b8b8c2",
      border: "#ffffff17",
      accent: "#f16a46",
      onAccent: "#111111",
      selected: "#64413e",
      focus: "#a6a0f5",
      mist: "#ffffff0d",
      scrim: "#000000cc",
      placeholder: "#8c8c95",
      success: "#5ac369",
      warning: "#d7a53d",
      danger: "#fb908b",
      info: "#6cb1ff",
      successSoft: "#2d3c35",
      warningSoft: "#3f382e",
      dangerSoft: "#443539",
      infoSoft: "#30394a",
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
      scrim: "#1d1b184d",
      placeholder: "#7f7970",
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

  it("dim the page behind a modal with the theme's scrim, lighter on a light theme", () => {
    const dark = catalog.get("synthryn");
    const light = catalog.get("paper");
    expect(dark && themeVariables(dark)["--color-scrim"]).toBe("#000000cc");
    expect(light && themeVariables(light)["--color-scrim"]).toBe("#1d1b184d");
  });

  it("keep a scrim a theme file authors", () => {
    const parsed = parseThemeSpec({
      id: "veil",
      name: "Veil",
      extends: "synthryn",
      colors: { scrim: "#10204080" },
    });
    expect("spec" in parsed).toBe(true);
    const veil =
      "spec" in parsed ? buildCatalog([...builtinThemes(), parsed.spec]).get("veil") : undefined;
    expect(veil && themeVariables(veil)["--color-scrim"]).toBe("#10204080");
  });

  it("give every theme an overlay layer that carries body text", () => {
    expect(catalog.themes.length).toBeGreaterThan(0);
    for (const theme of catalog.themes) {
      expect(theme.colors.overlay, theme.id).toMatch(/^#[0-9a-f]{6}/u);
    }
  });
});

describe("radius tokens", () => {
  const base = buildCatalog(builtinThemes()).get("synthryn");

  it("cascade: one base radius restyles every component kind that aliases it", () => {
    if (base === undefined) throw new Error("no default theme");
    const before = themeVariables(base);
    const after = themeVariables(applyOverrides(base, { radius: { control: "0px" } }));
    for (const kind of ["control", "field", "row", "block"]) {
      expect(before[`--radius-${kind}`]).toBe("0.5rem");
      expect(after[`--radius-${kind}`], kind).toBe("0px");
    }
    for (const kind of ["button", "chip", "tooltip", "pill", "card", "bubble"]) {
      expect(after[`--radius-${kind}`], kind).toBe(before[`--radius-${kind}`]);
    }
    const pill = themeVariables(applyOverrides(base, { radius: { pill: "0.25rem" } }));
    expect([pill["--radius-button"], pill["--radius-chip"]]).toEqual(["0.25rem", "0.25rem"]);
  });

  it("restyles SyTUI's own rounded-md / rounded-lg / rounded-xl parts with the base radii", () => {
    if (base === undefined) throw new Error("no default theme");
    const vars = themeVariables(applyOverrides(base, { radius: { control: "0px", card: "2px" } }));
    expect([vars["--radius-md"], vars["--radius-lg"], vars["--radius-xl"]]).toEqual([
      "0px",
      "2px",
      base.radius.dialog,
    ]);
  });

  it("keeps a component radius a theme set apart from its base token", () => {
    if (base === undefined) throw new Error("no default theme");
    const split = applyOverrides(base, { componentRadius: { field: "2px" } });
    const vars = themeVariables(applyOverrides(split, { radius: { control: "0px" } }));
    expect([vars["--radius-field"], vars["--radius-row"]]).toEqual(["2px", "0px"]);
  });

  it("refuse a radius that is not a CSS length, and an unknown component", () => {
    const parsed = parseThemeSpec({
      id: "bad",
      name: "Bad",
      radius: { control: "rounded-lg" },
      componentRadius: { sofa: "1px" },
    });
    const text = "problems" in parsed ? parsed.problems.join() : "";
    expect(text).toContain("radius.control");
    expect(text).toContain("componentRadius.sofa");
  });
});
