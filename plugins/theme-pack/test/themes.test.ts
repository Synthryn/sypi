import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHOICES } from "../../../apps/sypi/src/features/approvals/model.ts";
import { DIFF_CLASSES } from "../../../apps/sypi/src/features/tool-cards/diff-body.tsx";
import { contrast, flatten } from "../../../apps/sypi/src/theme/color.ts";
import { buildCatalog } from "../../../apps/sypi/src/theme/registry.ts";
import { loadUserThemes } from "../../../apps/sypi/src/theme/spec.ts";
import { BUILTIN_THEMES } from "../../../apps/sypi/src/theme/themes/builtin.ts";
import { THEMES } from "../src/themes.ts";
import { defaultThemesFolder, installThemes, ITEMS, planInstall } from "../src/install.ts";

const AA = 4.5;
const role = (token: string) =>
  token.replace(/-(\w)/gu, (_all, letter: string) => letter.toUpperCase());

function load() {
  const folder = mkdtempSync(join(tmpdir(), "sypi-themes-"));
  for (const theme of THEMES)
    writeFileSync(join(folder, `${theme.id}.json`), JSON.stringify(theme));
  return { folder, loaded: loadUserThemes(folder) };
}

function hueOf(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("theme pack", () => {
  it("has unique ids and at least twenty light and thirty dark themes", () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    expect(THEMES.filter((t) => t.scheme === "light").length).toBeGreaterThanOrEqual(20);
    expect(THEMES.filter((t) => t.scheme === "dark").length).toBeGreaterThanOrEqual(30);
  });

  it("ships two high-contrast pairs and a colour-blind-safe pair of both schemes", () => {
    for (const id of [
      "high-contrast-dark",
      "high-contrast-light",
      "high-contrast-midnight",
      "high-contrast-cream",
      "colorblind-safe-dark",
      "colorblind-safe-light",
    ]) {
      expect(THEMES.map((t) => t.id)).toContain(id);
    }
  });

  it("keeps success and danger of the colour-blind-safe themes apart in hue family: blue against orange, never green against red", () => {
    for (const id of ["colorblind-safe-dark", "colorblind-safe-light"]) {
      const colors = THEMES.find((t) => t.id === id)?.colors ?? {};
      expect(hueOf(colors["success"] ?? "#000000")).toBeGreaterThan(190);
      expect(hueOf(colors["success"] ?? "#000000")).toBeLessThan(260);
      expect(hueOf(colors["danger"] ?? "#000000")).toBeGreaterThan(10);
      expect(hueOf(colors["danger"] ?? "#000000")).toBeLessThan(40);
    }
  });

  it("ships at least thirty themes, a good share in each scheme, that load through the user-theme mechanism", async () => {
    const { folder, loaded } = load();
    const user = await loaded;
    rmSync(folder, { recursive: true });
    expect(user.problems).toEqual([]);
    expect(user.specs.length).toBeGreaterThanOrEqual(30);
    const catalog = buildCatalog(BUILTIN_THEMES, user.specs, user.problems);
    expect(catalog.problems).toEqual([]);
    const schemes = THEMES.map((t) => catalog.get(t.id)?.scheme);
    expect(schemes).toEqual(THEMES.map((t) => t.scheme));
  });

  const catalog = buildCatalog(
    BUILTIN_THEMES,
    THEMES.map((t) => ({ ...t })),
  );
  it.each(THEMES.map((t) => [t.id] as const))(
    "%s reaches WCAG AA like the built-in themes",
    (id) => {
      const theme = catalog.get(id);
      if (!theme) throw new Error(`${id} did not resolve`);
      const c = theme.colors;
      for (const ground of [c.canvas, c.surface, c.raised])
        for (const text of [c.ink, c.subtle, c.success, c.warning, c.danger, c.info])
          expect(contrast(flatten(text, ground), ground)).toBeGreaterThanOrEqual(AA);
      expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(AA);
      expect(CHOICES.length).toBeGreaterThan(0);
      for (const [, tone] of CHOICES) {
        const [fill, ink] = [/bg-([\w-]+)/u, /text-([\w-]+)/u].map((p) =>
          role(p.exec(tone)?.[1] ?? ""),
        ) as [keyof typeof c, keyof typeof c];
        const ground = flatten(c[fill], c.surface);
        expect(contrast(flatten(c[ink], ground), ground), tone).toBeGreaterThanOrEqual(AA);
      }
      for (const [row, soft, hue] of [
        [DIFF_CLASSES.lineAdded, "successSoft", "success"],
        [DIFF_CLASSES.lineRemoved, "dangerSoft", "danger"],
      ] as const) {
        expect(role(/bg-([\w-]+)/u.exec(row)?.[1] ?? "")).toBe(soft);
        const ground = flatten(c[soft], c.surface);
        expect(contrast(flatten(c.ink, ground), ground)).toBeGreaterThanOrEqual(AA);
        expect(contrast(flatten(c[hue], ground), ground)).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it("installs only missing themes and never overwrites a file the user changed", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-themes-"));
    writeFileSync(join(folder, "nord.json"), '{"mine":true}');
    const plan = planInstall(folder);
    expect(plan.install.map((t) => t.id)).not.toContain("nord");
    expect(plan.kept).toEqual(["nord"]);
    installThemes(folder, plan);
    expect(readFileSync(join(folder, "nord.json"), "utf8")).toBe('{"mine":true}');
    expect(readdirSync(folder)).toHaveLength(THEMES.length + 1);
    expect(readdirSync(join(folder, "icons"))).toHaveLength(ITEMS.length - THEMES.length);
    const again = planInstall(folder);
    expect(again.install).toEqual([]);
    expect(again.present).toHaveLength(ITEMS.length - 1);
    const user = await loadUserThemes(folder);
    expect(user.specs.map((s) => s.id)).toContain("tokyo-night");
    rmSync(folder, { recursive: true });
  });
});

describe("default themes folder", () => {
  it("is <home>/themes for the usual <home>/state layout", () => {
    expect(defaultThemesFolder("/h/state/abc")).toEqual({ folder: "/h/themes", standard: true });
  });
  it("sits beside any other state directory and says it is not the standard place", () => {
    expect(defaultThemesFolder("/tmp/run-1/abc")).toEqual({
      folder: "/tmp/run-1/themes",
      standard: false,
    });
  });
});
