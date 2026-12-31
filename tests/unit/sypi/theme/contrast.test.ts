import { COMPONENT_TOKENS } from "@synthryn/sytui";
import { describe, expect, it } from "vitest";
import { CHOICES } from "../../../../apps/sypi/src/features/approvals/model.ts";
import { DIFF_CLASSES } from "../../../../apps/sypi/src/features/tool-cards/diff-body.tsx";
import { contrast, flatten } from "../../../../apps/sypi/src/theme/color.ts";
import { themeVariables } from "../../../../apps/sypi/src/theme/css.ts";
import {
  auditContrast,
  CELL_COLOR_ROLES,
  MINIMUM_LAYER_STEP,
  resolveTheme,
} from "../../../../apps/sypi/src/theme/derive.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { BASE_DESIGN, type ThemeSpec } from "../../../../apps/sypi/src/theme/tokens.ts";

const AA = 4.5;
const catalog = buildCatalog(builtinThemes());
// `primary` is the utility name of the `accent` role.
const role = (token: string) =>
  token === "primary"
    ? "accent"
    : token.replace(/-(\w)/gu, (_all, letter: string) => letter.toUpperCase());

describe("theme token derivation", () => {
  it("resolves all shipped themes without problems: 38 dark, 31 light, distinct ids", () => {
    // `problems` covers user themes only; the built-ins are audited here instead of on every start.
    expect(catalog.themes.flatMap((theme) => auditContrast(theme))).toEqual([]);
    const ids = catalog.themes.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(69);
    expect(catalog.themes.filter((theme) => theme.scheme === "dark")).toHaveLength(38);
    expect(catalog.themes.filter((theme) => theme.scheme === "light")).toHaveLength(31);
    expect(ids.slice(0, 7)).toEqual([
      "synthryn",
      "paper",
      "midnight",
      "mono",
      "forest",
      "ember",
      "slate",
    ]);
  });

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: body, secondary and semantic text reach WCAG AA on every surface",
    (_id, theme) => {
      const c = theme.colors;
      for (const ground of [c.canvas, c.surface, c.raised]) {
        for (const text of [c.ink, c.subtle, c.success, c.warning, c.danger, c.info]) {
          expect(contrast(flatten(text, ground), ground)).toBeGreaterThanOrEqual(AA);
        }
      }
      expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(AA);
    },
  );

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: the selected row of a list keeps body and secondary text at AA and stands out from its ground",
    (_id, theme) => {
      const c = theme.colors;
      for (const text of [c.ink, c.subtle]) {
        expect(contrast(flatten(text, c.selected), c.selected)).toBeGreaterThanOrEqual(AA);
      }
      expect(contrast(c.selected, c.raised)).toBeGreaterThan(1.05);
    },
  );

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: every approval dock button's text reaches WCAG AA on its own fill",
    (_id, theme) => {
      expect(CHOICES.length).toBeGreaterThan(0);
      for (const [, tone] of CHOICES) {
        const [fill, ink] = [/bg-([\w-]+)/u, /text-([\w-]+)/u].map((pattern) =>
          role(pattern.exec(tone)?.[1] ?? ""),
        ) as [keyof typeof theme.colors, keyof typeof theme.colors];
        const ground = flatten(theme.colors[fill], theme.colors.surface);
        expect(contrast(flatten(theme.colors[ink], ground), ground), tone).toBeGreaterThanOrEqual(
          AA,
        );
      }
    },
  );

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: diff rows are green and red from the theme and their marker and code stay readable",
    (_id, theme) => {
      const fill = (row: string) => role(/bg-([\w-]+)/u.exec(row)?.[1] ?? "");
      const mark = (row: string) => role(/text-([\w-]+)/u.exec(row)?.[1] ?? "");
      for (const [row, marker, soft, hue] of [
        [DIFF_CLASSES.lineAdded, DIFF_CLASSES.markerAdded, "successSoft", "success"],
        [DIFF_CLASSES.lineRemoved, DIFF_CLASSES.markerRemoved, "dangerSoft", "danger"],
      ] as const) {
        expect([fill(row), mark(marker)]).toEqual([soft, hue]);
        const ground = flatten(theme.colors[soft], theme.colors.surface);
        // The code is body text; the one-character marker is a graphic (WCAG 1.4.11: 3:1).
        expect(contrast(flatten(theme.colors.ink, ground), ground)).toBeGreaterThanOrEqual(AA);
        expect(contrast(flatten(theme.colors[hue], ground), ground)).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: canvas, surface and raised are visibly distinct layers and the focus ring reads as a graphic",
    (_id, theme) => {
      const c = theme.colors;
      expect(contrast(c.surface, c.canvas)).toBeGreaterThanOrEqual(MINIMUM_LAYER_STEP);
      expect(contrast(c.raised, c.surface)).toBeGreaterThanOrEqual(MINIMUM_LAYER_STEP);
      // Graphics (the focus ring) need 3:1 on every layer (WCAG 1.4.11).
      for (const ground of [c.canvas, c.surface, c.raised]) {
        expect(contrast(c.focus, ground)).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: every SyTUI component token has a SyPi value that reads on its surface",
    (_id, theme) => {
      const variables = themeVariables(theme);
      expect(COMPONENT_TOKENS.length).toBeGreaterThan(0);
      for (const token of COMPONENT_TOKENS) {
        expect(variables[`--color-${token}`], token).toBeDefined();
      }
      const canvas = variables["--color-background"] ?? "";
      const flat = (token: string, ground = canvas) =>
        flatten(variables[`--color-${token}`] ?? "", ground);
      // Each fill with the text the library puts on it; a token this SyTUI lacks is still SyPi's.
      for (const [fill, ink] of [
        ["background", "foreground"],
        ["card", "card-foreground"],
        ["popover", "popover-foreground"],
        ["primary", "primary-foreground"],
        ["accent", "accent-foreground"],
        ["selection", "selection-foreground"],
        ["secondary", "secondary-foreground"],
        ["muted", "muted-foreground"],
        ["destructive", "destructive-foreground"],
        ["sidebar", "sidebar-foreground"],
        ["sidebar-primary", "sidebar-primary-foreground"],
        ["sidebar-accent", "sidebar-accent-foreground"],
        ["ring", "ring-foreground"],
        ["focus", "focus-foreground"],
      ] as const) {
        const ground = flat(fill);
        expect(contrast(flat(ink, ground), ground), `${ink} on ${fill}`).toBeGreaterThanOrEqual(AA);
      }
      // Code is drawn on the page, on cards and in dialogs.
      for (const ink of ["code-keyword", "code-number"]) {
        for (const surface of ["background", "card", "popover"]) {
          const ground = flat(surface);
          expect(
            contrast(flat(ink, ground), ground),
            `${ink} on ${surface}`,
          ).toBeGreaterThanOrEqual(AA);
        }
      }
      for (const [edge, surfaces] of [
        ["ring", ["background", "card", "popover"]],
        ["input", ["background", "card", "popover"]],
        ["sidebar-ring", ["sidebar"]],
      ] as const) {
        expect(surfaces.length).toBeGreaterThan(0);
        for (const surface of surfaces) {
          const ground = flat(surface);
          expect(
            contrast(flat(edge, ground), ground),
            `${edge} on ${surface}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    },
  );

  it("derives a raised layer one visible step above a surface that authors none", () => {
    const base = {
      id: "t",
      name: "T",
      colors: { canvas: "#101010", surface: "#181818", accent: "#f16a46" },
    };
    const theme = resolveTheme("t", new Map([["t", base]]));
    expect(contrast(theme.colors.raised, theme.colors.surface)).toBeGreaterThanOrEqual(
      MINIMUM_LAYER_STEP,
    );
  });

  it("keeps every elevation blur within what SyTUI's shadow renderer accepts (max 64)", () => {
    expect(Object.values(BASE_DESIGN.elevation)).not.toHaveLength(0);
    for (const shadow of Object.values(BASE_DESIGN.elevation)) {
      expect(shadow).toMatch(/^shadow-(sm|md|lg|xl)$/u);
    }
  });

  it("derives the colour scheme from the canvas when no theme states one", () => {
    expect(catalog.get("midnight")?.scheme).toBe("dark");
    expect(catalog.get("paper")?.scheme).toBe("light");
  });

  it("lifts a derived semantic colour on a light canvas until it is readable", () => {
    const light: ThemeSpec = {
      id: "daylight",
      name: "Daylight",
      colors: { canvas: "#ffffff", surface: "#f4f4f4", accent: "#0b57d0" },
    };
    const theme = resolveTheme("daylight", new Map([[light.id, light]]));
    expect(theme.scheme).toBe("light");
    expect(contrast(theme.colors.warning, theme.colors.surface)).toBeGreaterThanOrEqual(AA);
  });

  it("derives opaque 6-digit hex cell-route tokens (no alpha channel) for every built-in theme", () => {
    expect(CELL_COLOR_ROLES.length).toBeGreaterThan(0);
    expect(catalog.themes).toHaveLength(69);
    for (const theme of catalog.themes) {
      for (const cellRole of CELL_COLOR_ROLES) {
        expect(theme.colors[cellRole], `${theme.id}.${cellRole}`).toMatch(/^#[0-9a-f]{6}$/u);
      }
    }
  });

  it("reports an authored pair below AA and accepts a sound one", () => {
    const base = {
      id: "t",
      name: "T",
      colors: { canvas: "#101010", surface: "#181818", accent: "#f16a46" },
    };
    const weak = resolveTheme(
      "t",
      new Map([["t", { ...base, colors: { ...base.colors, ink: "#202020" } }]]),
    );
    const sound = resolveTheme("t", new Map([["t", base]]));
    expect(auditContrast(weak).some((line) => line.startsWith("ink on surface"))).toBe(true);
    expect(auditContrast(sound)).toEqual([]);
  });
});
