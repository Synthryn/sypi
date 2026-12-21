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
    expect(ICON_IDS.length).toBeGreaterThan(0);
    for (const id of ICON_IDS) {
      const glyph = ascii?.icons[id];
      expect(glyph, `ascii ${id}`).toMatch(/^[\x21-\x7e]+$/u);
      expect(glyph, `ascii ${id}`).not.toBe("?");
    }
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
      scrim: "#00000047",
      placeholder: "#84848c",
      success: "#43ba54",
      warning: "#d39b26",
      danger: "#fa827c",
      info: "#5ba8ff",
      successSoft: "#27372d",
      warningSoft: "#3b3327",
      dangerSoft: "#402f33",
      infoSoft: "#2a3545",
      borderSolid: "#39393c",
      subtleLow: "#717178",
      inkDim: "#8a8a8e",
      subtleDim: "#66666d",
      accentDim: "#8d4330",
      successDim: "#2d6f38",
      warningDim: "#7d5e1f",
      dangerDim: "#92504e",
      infoDim: "#3b6596",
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
      accent: "#a23f26",
      onAccent: "#ffffff",
      selected: "#eac8bf",
      focus: "#6659b8",
      mist: "#1d1b180d",
      scrim: "#1d1b1826",
      placeholder: "#7f7970",
      success: "#24692d",
      warning: "#785714",
      danger: "#a23530",
      info: "#325e91",
      successSoft: "#d3d8c6",
      warningSoft: "#dfd5c3",
      dangerSoft: "#e5d1c7",
      infoSoft: "#d5d6d4",
      borderSolid: "#bdb7ab",
      subtleLow: "#90897f",
      inkDim: "#757169",
      subtleDim: "#999387",
      accentDim: "#be8571",
      successDim: "#799c75",
      warningDim: "#a79267",
      dangerDim: "#be7f76",
      infoDim: "#8196ac",
    });
  });

  it("exposes --color-hair from border on pixels and from opaque borderSolid on cell terminals", () => {
    const dark = catalog.get("synthryn");
    if (dark === undefined) throw new Error("no default theme");
    expect(themeVariables(dark)["--color-hair"]).toBe(dark.colors.border);
    expect(themeVariables(dark, { cell: true })["--color-hair"]).toBe(dark.colors.borderSolid);
    expect(themeVariables(dark)["--color-border-solid"]).toBe(dark.colors.borderSolid);
    expect(themeVariables(dark)["--color-subtle-low"]).toBe(dark.colors.subtleLow);
    expect(themeVariables(dark)["--color-ink-dim"]).toBe(dark.colors.inkDim);
  });

  it("dim the page behind a modal with the theme's scrim, lighter on a light theme", () => {
    const dark = catalog.get("synthryn");
    const light = catalog.get("paper");
    expect(dark && themeVariables(dark)["--color-scrim"]).toBe("#00000047");
    expect(light && themeVariables(light)["--color-scrim"]).toBe("#1d1b1826");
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
    expect([
      before["--radius-sm"],
      before["--radius-control"],
      before["--radius-card"],
      before["--radius-dialog"],
      before["--radius-pill"],
    ]).toEqual(["0.25rem", "0.5rem", "0.75rem", "1.25rem", "9999px"]);
    const after = themeVariables(applyOverrides(base, { radius: { control: "0px" } }));
    for (const kind of ["control", "button", "field", "row", "block"]) {
      expect(before[`--radius-${kind}`], kind).toBe("0.5rem");
      expect(after[`--radius-${kind}`], kind).toBe("0px");
    }
    for (const kind of ["sm", "chip", "tooltip", "pill", "card", "bubble"]) {
      expect(after[`--radius-${kind}`], kind).toBe(before[`--radius-${kind}`]);
    }
    const pill = themeVariables(applyOverrides(base, { radius: { pill: "0.25rem" } }));
    expect([pill["--radius-button"], pill["--radius-chip"], pill["--radius-tooltip"]]).toEqual([
      "0.5rem",
      "0.25rem",
      "0.25rem",
    ]);
  });

  it("zeroes every radius variable in square mode", () => {
    if (base === undefined) throw new Error("no default theme");
    const vars = themeVariables(base, { square: true });
    const radii = Object.entries(vars).filter(([name]) => name.startsWith("--radius-"));
    expect(radii.length).toBeGreaterThanOrEqual(15);
    expect(radii.filter(([, value]) => value !== "0px")).toEqual([]);
  });

  it("accepts radius.sm in theme specs", () => {
    const parsed = parseThemeSpec({ id: "tight", name: "Tight", radius: { sm: "2px" } });
    expect("spec" in parsed).toBe(true);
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
