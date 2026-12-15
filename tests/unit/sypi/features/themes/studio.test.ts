import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { watchThemes, type ThemeWatch } from "../../../../../apps/sypi/src/theme/live.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { contrast } from "../../../../../apps/sypi/src/theme/color.ts";
import { COLOR_ROLES } from "../../../../../apps/sypi/src/theme/tokens.ts";
import { failing, FLAT, warned } from "../../../../../apps/sypi/src/features/themes/model.ts";
import { createStudio } from "../../../../../apps/sypi/src/features/themes/studio.ts";
import { listThemeFiles } from "../../../../../apps/sypi/src/features/themes/files.ts";

const roots: string[] = [];
const watches: ThemeWatch[] = [];
afterEach(() => {
  for (const w of watches.splice(0)) w.stop();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const until = async (done: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 300 && !done(); tries++) await sleep(10);
  expect(done()).toBe(true);
};
const readable = (t?: { colors: Record<string, string> }) =>
  contrast(t?.colors["accent"] ?? "", t?.colors["canvas"] ?? "") >= 4.5;
const row = (role: string): number => FLAT.findIndex((entry) => entry.role === role);

function setup(settings: Record<string, Record<string, unknown>> = {}, themeId = "synthryn") {
  const root = mkdtempSync(join(tmpdir(), "sypi-studio-"));
  roots.push(root);
  const themes = join(root, "themes");
  const config = createStore(testConfig(settings));
  config.set((c) => ({
    ...c,
    theme: { ...c.theme, directory: themes },
    studio: { ...c.studio, exportDirectory: join(root, "out") },
  }));
  const app = createAppStore({ themeId, runtime: undefined });
  const live = watchThemes({
    builtin: builtinThemes(),
    directory: () => themes,
    initial: buildCatalog(builtinThemes()),
    pollMs: 20,
  });
  watches.push(live);
  const studio = createStudio({ app, config, catalog: live.catalog });
  return { root, themes, config, app, live, studio };
}

describe("editing tokens", () => {
  it("starts on a copy of the current theme that inherits from it and edits nothing", () => {
    const { studio } = setup();
    studio.open();
    const { draft, theme } = studio.state.get();
    expect(draft).toMatchObject({ extends: "synthryn", edits: {}, fresh: true });
    expect(draft?.id).toBe("synthryn-dark-custom");
    expect(theme?.colors.canvas).toBe("#131316");
  });

  it("applies a typed colour at once, keeps the typed text and ignores half-typed ones", () => {
    const { studio } = setup();
    studio.open();
    studio.select(row("accent"));
    studio.typeHex("#00AAFF");
    expect(studio.state.get().theme?.colors.accent).toBe("#00aaff");
    expect(studio.state.get().hex).toBe("#00AAFF");
    studio.typeHex("#00aaf");
    expect(studio.state.get()).toMatchObject({ hexValid: false });
    expect(studio.state.get().theme?.colors.accent).toBe("#00aaff");
    studio.typeHex("0f0");
    expect(studio.state.get().theme?.colors.accent).toBe("#00aaff");
    studio.commitHex();
    expect(studio.state.get().theme?.colors.accent).toBe("#00ff00");
    expect(studio.state.get().hex).toBe("#00ff00");
  });

  it("a derived token follows an edited one until it is edited itself", () => {
    // Synthryn authors its selection; a palette theme derives it from the accent.
    const { studio } = setup({}, "nord");
    studio.open();
    const before = studio.state.get().theme?.colors.selected;
    const accent = studio.state.get().theme?.colors.accent;
    studio.select(row("accent"));
    studio.typeHex("#00aaff");
    expect(studio.state.get().theme?.colors.selected).not.toBe(before);
    studio.reset();
    expect(studio.state.get().theme?.colors.accent).toBe(accent);
    expect(studio.state.get().theme?.colors.selected).toBe(before);
  });

  it("nudges by the lightness and hue steps from the settings", () => {
    const small = setup({ studio: { nudge: 2, hueStep: 10 } });
    const large = setup({ studio: { nudge: 20, hueStep: 90 } });
    for (const { studio } of [small, large]) {
      studio.open();
      studio.select(row("surface"));
      studio.nudge("lighten");
    }
    const [a = "", b = ""] = [small, large].map(
      (m) => m.studio.state.get().theme?.colors.surface ?? "",
    );
    expect(a).not.toBe("#232323");
    expect(b > a).toBe(true);
    for (const { studio } of [small, large]) {
      studio.select(row("accent"));
      studio.nudge("hueUp");
    }
    expect(small.studio.state.get().theme?.colors.accent).not.toBe(
      large.studio.state.get().theme?.colors.accent,
    );
  });

  it("warns when an edit drops a text pair below AA and clears when it is put right", () => {
    const { studio } = setup();
    studio.open();
    studio.select(row("ink"));
    studio.typeHex("#262626");
    const { theme } = studio.state.get();
    expect(theme?.colors.ink).toBe("#262626");
    expect(theme === undefined ? 0 : failing(theme)).toBeGreaterThan(0);
    expect(theme === undefined ? false : warned(theme).has("ink")).toBe(true);
    studio.reset();
    const fixed = studio.state.get().theme;
    expect(fixed === undefined ? 1 : failing(fixed)).toBe(0);
  });

  it("derives a palette from the accent and flips between dark and light", () => {
    const { studio } = setup();
    studio.open();
    studio.select(row("accent"));
    studio.typeHex("#2a9d8f");
    studio.derive();
    const dark = studio.state.get().theme;
    expect(dark?.scheme).toBe("dark");
    expect(readable(dark)).toBe(true);
    expect(dark?.colors.canvas).not.toBe("#131316");
    studio.flipScheme();
    const light = studio.state.get().theme;
    expect(light?.scheme).toBe("light");
    expect(readable(light)).toBe(true);
    expect((light?.colors.canvas ?? "") > (dark?.colors.canvas ?? "")).toBe(true);
  });
});

describe("saving, loading and deleting", () => {
  it("saves a user theme that inherits from its base, and a reopened studio loads it back", async () => {
    const { studio, themes, app, live } = setup();
    studio.open();
    studio.setName("Ocean Dusk");
    studio.select(row("accent"));
    studio.typeHex("#00aaff");
    studio.save();
    const file = join(themes, "ocean-dusk.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      id: "ocean-dusk",
      name: "Ocean Dusk",
      extends: "synthryn",
      colors: { accent: "#00aaff" },
    });
    expect(studio.state.get().draft).toMatchObject({ id: "ocean-dusk", fresh: false });
    await until(() => app.get().themeId === "ocean-dusk");
    expect(live.catalog.get("ocean-dusk")?.colors.accent).toBe("#00aaff");

    studio.close();
    studio.open();
    expect(studio.state.get().draft).toMatchObject({
      id: "ocean-dusk",
      name: "Ocean Dusk",
      edits: { accent: "#00aaff" },
    });
    expect(studio.state.get().theme?.colors.accent).toBe("#00aaff");
  });

  it("saving again edits the same file rather than adding another", () => {
    const { studio, themes } = setup();
    studio.open();
    studio.setName("Twice");
    studio.save();
    studio.select(row("accent"));
    studio.typeHex("#112233");
    studio.save();
    expect(listThemeFiles(themes).map((f) => f.spec.id)).toEqual(["twice"]);
    expect(listThemeFiles(themes)[0]?.spec.colors?.accent).toBe("#112233");
  });

  it("refuses a built-in id, another saved theme's id and a missing name, writing nothing", () => {
    const { studio, themes } = setup();
    studio.open();
    studio.setName("Midnight");
    studio.save();
    expect(studio.state.get().notice).toMatchObject({ ok: false });
    expect(studio.state.get().notice?.text).toContain("midnight");
    studio.setName("   ");
    studio.save();
    expect(studio.state.get().notice?.text).toContain("name");
    expect(existsSync(themes)).toBe(false);
  });

  it("will not overwrite a different saved theme with a new draft of the same name", () => {
    const { studio, themes } = setup();
    studio.open();
    studio.setName("Taken");
    studio.select(row("accent"));
    studio.typeHex("#112233");
    studio.save();
    studio.close();
    studio.open();
    studio.setName("Taken");
    studio.select(row("accent"));
    studio.typeHex("#445566");
    studio.save();
    expect(studio.state.get().notice).toMatchObject({ ok: false });
    expect(studio.state.get().notice?.text).toContain("taken");
    expect(listThemeFiles(themes)[0]?.spec.colors?.accent).toBe("#112233");
  });

  it("deletes the saved theme only on the second press and falls back to its base", async () => {
    const { studio, themes, app } = setup();
    studio.open();
    studio.setName("Short Lived");
    studio.save();
    await until(() => app.get().themeId === "short-lived");
    studio.remove();
    expect(studio.state.get().confirmRemove).toBe(true);
    expect(listThemeFiles(themes)).toHaveLength(1);
    studio.remove();
    expect(listThemeFiles(themes)).toEqual([]);
    expect(app.get().themeId).toBe("synthryn");
    expect(studio.state.get().draft?.fresh).toBe(true);
  });

  it("refuses to delete a theme that was never saved", () => {
    const { studio } = setup();
    studio.open();
    studio.remove();
    expect(studio.state.get().notice?.ok).toBe(false);
    expect(studio.state.get().confirmRemove).toBe(false);
  });
});

describe("editing built-in themes and adding your own", () => {
  it("edits a built-in in place as a user copy under its id that holds only the changes", async () => {
    const { studio, themes, app, live } = setup({}, "nord");
    const shipped = live.catalog.get("nord");
    studio.open("nord");
    expect(studio.state.get().draft).toMatchObject({
      id: "nord",
      name: "Nord",
      extends: "nord",
      edits: {},
      fresh: false,
    });
    studio.select(row("accent"));
    studio.typeHex("#ff8800");
    studio.save();
    expect(JSON.parse(readFileSync(join(themes, "nord.json"), "utf8"))).toEqual({
      id: "nord",
      name: "Nord",
      extends: "nord",
      colors: { accent: "#ff8800" },
    });
    await until(() => live.catalog.userIds.has("nord"));
    const edited = live.catalog.get("nord");
    expect(edited?.colors.canvas).toBe(shipped?.colors.canvas);
    expect(edited?.colors.selected).not.toBe(shipped?.colors.selected);
    expect(live.catalog.userIds.has("nord")).toBe(true);
    expect(live.catalog.themes.filter((theme) => theme.id === "nord")).toHaveLength(1);
    expect(app.get().themeId).toBe("nord");
  });

  it("resets an edited built-in on the second press and keeps showing it", async () => {
    const { studio, themes, app, live } = setup({}, "nord");
    studio.open("nord");
    studio.select(row("accent"));
    studio.typeHex("#ff8800");
    studio.save();
    await until(() => live.catalog.userIds.has("nord"));
    studio.close();
    studio.open("nord");
    expect(studio.state.get().draft?.edits).toEqual({ accent: "#ff8800" });
    studio.remove();
    expect(studio.state.get().confirmRemove).toBe(true);
    expect(listThemeFiles(themes)).toHaveLength(1);
    studio.remove();
    expect(listThemeFiles(themes)).toEqual([]);
    expect(studio.state.get().notice).toMatchObject({ ok: true });
    expect(studio.state.get().draft).toMatchObject({ id: "nord", edits: {}, fresh: false });
    expect(app.get().themeId).toBe("nord");
    await until(() => !live.catalog.userIds.has("nord"));
    expect(live.catalog.get("nord")?.colors.accent).toBe("#88c0d0");
  });

  it("duplicates a theme into a new one of the same colours without touching the original", async () => {
    const { studio, themes, live } = setup({}, "nord");
    studio.open("nord");
    studio.duplicate();
    const { draft, theme } = studio.state.get();
    expect(draft).toMatchObject({ id: "nord-copy", name: "Nord copy", fresh: true });
    expect(theme?.colors).toEqual(live.catalog.get("nord")?.colors);
    studio.setName("Nord Night");
    studio.select(row("accent"));
    studio.typeHex("#aa66ff");
    studio.save();
    const saved = JSON.parse(readFileSync(join(themes, "nord-night.json"), "utf8"));
    expect(saved).toMatchObject({ id: "nord-night", name: "Nord Night", scheme: "dark" });
    expect(saved.extends).toBeUndefined();
    expect(saved.colors.accent).toBe("#aa66ff");
    await until(() => live.catalog.get("nord-night") !== undefined);
    expect(live.catalog.get("nord")?.colors.accent).toBe("#88c0d0");
    expect(live.catalog.userIds.has("nord")).toBe(false);
    studio.remove();
    studio.remove();
    expect(listThemeFiles(themes)).toEqual([]);
  });

  it("still refuses a new theme named after a built-in", () => {
    const { studio, themes } = setup({}, "nord");
    studio.open("nord");
    studio.duplicate();
    studio.setName("Dracula");
    studio.save();
    expect(studio.state.get().notice).toMatchObject({ ok: false });
    expect(existsSync(themes)).toBe(false);
  });

  it("opens the current theme as a copy when no theme is named", () => {
    const { studio } = setup({}, "nord");
    studio.open();
    expect(studio.state.get().draft).toMatchObject({ extends: "nord", fresh: true });
  });
});

describe("export and import", () => {
  it("exports a self-contained theme file and imports it back into another studio", () => {
    const first = setup();
    first.studio.open();
    first.studio.setName("Shared Look");
    first.studio.select(row("accent"));
    first.studio.typeHex("#00aaff");
    first.studio.exportFile();
    const file = first.studio.state.get().file;
    const shared = JSON.parse(readFileSync(file, "utf8"));
    expect(shared).toMatchObject({ id: "shared-look", name: "Shared Look", scheme: "dark" });
    expect(shared.extends).toBeUndefined();
    expect(Object.keys(shared.colors).toSorted()).toEqual([...COLOR_ROLES].toSorted());

    const second = setup({}, "paper");
    second.studio.open();
    second.studio.setFile(file);
    second.studio.importFile();
    const { draft, theme, notice } = second.studio.state.get();
    expect(notice?.ok).toBe(true);
    expect(draft).toMatchObject({ id: "shared-look", name: "Shared Look", fresh: true });
    expect(theme?.colors.accent).toBe("#00aaff");
    expect(theme?.colors).toEqual(first.studio.state.get().theme?.colors);
  });

  it("explains a file that is not a theme and keeps the draft as it was", () => {
    const { studio, root } = setup();
    studio.open();
    const bad = join(root, "bad.json");
    writeFileSync(bad, JSON.stringify({ id: "Bad Id", colors: { canvas: "red" } }));
    studio.setFile(bad);
    const before = studio.state.get().draft;
    studio.importFile();
    expect(studio.state.get().notice?.ok).toBe(false);
    expect(studio.state.get().draft).toBe(before);
    studio.setFile(join(root, "missing.json"));
    studio.importFile();
    expect(studio.state.get().notice?.ok).toBe(false);
  });

  it("exports to the folder the setting names", () => {
    const { studio, root } = setup();
    studio.open();
    expect(studio.state.get().file).toBe(join(root, "out", "synthryn-dark-custom.json"));
  });
});

describe("applying live", () => {
  it("leaves the app's colours alone by default and restores them on close when on", () => {
    const off = setup();
    off.studio.open();
    off.studio.select(row("accent"));
    off.studio.typeHex("#00aaff");
    expect(off.config.get().theme.overrides).toEqual({});

    const on = setup({ studio: { applyLive: true } });
    on.studio.open();
    on.studio.select(row("accent"));
    on.studio.typeHex("#00aaff");
    expect(on.config.get().theme.overrides.colors?.accent).toBe("#00aaff");
    on.studio.close();
    expect(on.config.get().theme.overrides).toEqual({});
  });
});
