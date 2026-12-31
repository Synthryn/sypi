import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { mountFeature } from "../testing.tsx";
import {
  themeStudioFeature,
  THEME_STUDIO_OPEN,
} from "../../../../../apps/sypi/src/features/themes/index.tsx";
import { nudge } from "../../../../../apps/sypi/src/features/themes/model.ts";

const catalog = buildCatalog(builtinThemes());
const roots: string[] = [];
let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  rows = 50,
  columns = 140,
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-studio-view-"));
  roots.push(root);
  const themes = join(root, "themes");
  const switched: string[] = [];
  const m = await mountFeature(themeStudioFeature({ catalog }), ["palette"], {
    settings,
    columns,
    rows,
    before: ({ actions }) =>
      actions.register({
        id: "theme.set",
        title: "Switch theme",
        slash: ["theme"],
        run: (id) => void switched.push(id ?? ""),
      }),
  });
  m.config.set((c) => ({ ...c, theme: { ...c.theme, directory: themes } }));
  // The directory change must be drawn before the studio opens: a render still in flight when the sheet mounts takes the colour field's focus claim with it.
  await m.settle();
  unmount = () => m.view.unmount();
  const open = async () => {
    await m.actions.run(THEME_STUDIO_OPEN);
    await m.settle();
  };
  const keys = async (text: string) => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  return { ...m, open, keys, themes, switched };
}

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

describe("theme studio file field", () => {
  it("shows a long path with its middle cut until the field has the focus", async () => {
    const m = await mount({}, 60, 80);
    await m.open();
    // The export directory is the temp folder, far longer than the field is wide.
    expect(m.view.frame()).toMatch(/File[\s▐]+\/nonexistent-sypi-home\/.*….*dark-custom\.json/u);
  });
});

describe("theme studio in a short window", () => {
  it("stays where it was scrolled when a colour is picked", async () => {
    const m = await mount({}, 22, 60);
    await m.open();
    expect(m.view.frame()).toContain("Every text pair reaches AA");
    // The colour field, which takes the keys back, is below the sheet's edge.
    await m.view.user.press(m.view.getByText(/^surface$/u));
    await m.settle();
    expect(m.view.frame()).toContain("Every text pair reaches AA");
  });
});

describe("theme studio on a phone", () => {
  it("wraps its controls inside the window instead of cutting them at the edge", async () => {
    const m = await mount({}, 70, 40);
    await m.open();
    const frame = m.view.frame();
    for (const text of ["Surface", "1/6", "Hue +", "Export", "Save"]) expect(frame).toContain(text);
    expect(
      Math.max(...frame.split("\n").map((line) => Array.from(line).length)),
    ).toBeLessThanOrEqual(40);
  });

  it("keeps button pairs together at 45 columns: no row holds one button alone", async () => {
    const m = await mount({}, 70, 45);
    await m.open();
    const lines = m.view.frame().split("\n");
    const together = (a: string, b: string) =>
      lines.some((line) => line.includes(a) && line.includes(b));
    expect(together("Hue +", "Reset")).toBe(true);
    expect(together("Export", "Import")).toBe(true);
    expect(together("From accent", "Scheme")).toBe(true);
  });
});

describe("theme studio", () => {
  it("opens on the current theme with its groups, tokens, contrast line and a preview", async () => {
    const m = await mount();
    await m.open();
    const frame = m.view.frame();
    for (const text of [
      "Theme studio",
      "Surface",
      "Syntax",
      "Diff",
      "canvas",
      "#131316",
      "Every text pair reaches AA",
      "Preview",
      "Refactor the parser",
      "read src/lexer.ts",
      "Approve",
      "return a + b",
    ]) {
      expect(frame).toContain(text);
    }
  });

  it("Page Up and Page Down nudge the selected token by the lightness step setting", async () => {
    const small = await mount({ studio: { nudge: 5 } });
    await small.open();
    await small.keys("{PageUp}");
    expect(small.view.frame()).toContain(nudge("#131316", { lightness: 5 }));
    await small.view.unmount();
    unmount = undefined;

    const large = await mount({ studio: { nudge: 20 } });
    await large.open();
    await large.keys("{PageUp}");
    expect(large.view.frame()).toContain(nudge("#131316", { lightness: 20 }));
    expect(large.view.frame()).not.toContain(nudge("#131316", { lightness: 5 }));
    await large.keys("{PageDown}");
    expect(large.view.frame()).toContain("#131316");
  });

  it("typing a colour redraws the token and a text pair below AA is warned about", async () => {
    const m = await mount();
    await m.open();
    // canvas, surface, raised, overlay, border, mist, scrim, selected, then ink.
    await m.keys("{ArrowDown}".repeat(8));
    expect(m.view.frame()).toMatch(/ink\s+derived\s+#ececf0/u);
    await m.keys(
      "{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}#262626",
    );
    const frame = m.view.frame();
    expect(frame).toMatch(/ink\s+edited\s+#262626/u);
    expect(frame).toMatch(/Text pairs below AA: \d+/u);
    expect(frame).toContain("ink on canvas");
  });

  it("an invalid colour is explained and does not change the token, even half way through deleting", async () => {
    const m = await mount();
    await m.open();
    await m.keys(
      "{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}#12",
    );
    expect(m.view.frame()).toContain("#12 is not a #rrggbb colour");
    expect(m.view.frame()).toMatch(/canvas\s+derived\s+#131316/u);
  });

  it("draws the preview beside the editor when wide and under it when below the stack width", async () => {
    const wide = await mount({ studio: { stackBelow: 100 } });
    await wide.open();
    expect(rowOf(wide.view.frame(), "Preview")).toBeLessThan(rowOf(wide.view.frame(), "Import"));
    await wide.view.unmount();
    unmount = undefined;
    const stacked = await mount({ studio: { stackBelow: 200 } }, 120);
    await stacked.open();
    expect(rowOf(stacked.view.frame(), "Preview")).toBeGreaterThan(
      rowOf(stacked.view.frame(), "Import"),
    );
  });

  it("keeps Duplicate, Delete and Save in a footer that stays on screen in a short window", async () => {
    const m = await mount({}, 30, 90);
    await m.open();
    const frame = m.view.frame();
    const save = rowOf(frame, "Save");
    expect(save).toBeGreaterThan(-1);
    expect(rowOf(frame, "Duplicate")).toBe(save);
    expect(rowOf(frame, "Delete")).toBe(save);
  });

  it("on a phone the footer is buttons only: the contrast verdict is a single line above the editor", async () => {
    const m = await mount({}, 60, 45);
    await m.open();
    const frame = m.view.frame();
    const lines = frame.split("\n");
    const verdict = lines.filter((line) => line.includes("Every text pair reaches AA"));
    expect(verdict).toHaveLength(1);
    const footer = lines[rowOf(frame, "Save")] ?? "";
    expect(footer).toContain("Duplicate");
    expect(footer).not.toContain("AA");
    expect(rowOf(frame, "Every text pair reaches AA")).toBeLessThan(rowOf(frame, "Surface"));
  });

  it("Duplicate names its source as 'Based on' and a plain edit of a theme names none", async () => {
    const m = await mount();
    await m.actions.run(THEME_STUDIO_OPEN, "synthryn");
    await m.settle();
    expect(m.view.frame()).not.toContain("Based on");
    await m.view.user.press(m.view.getByRole("button", { name: "Duplicate" }));
    await m.settle();
    expect(m.view.frame()).toContain("Based on Synthryn Dark");
  });

  it("Ctrl+S saves the theme as a user theme file and says where", async () => {
    const m = await mount();
    await m.open();
    await m.keys("{PageUp}{Control>}s{/Control}");
    expect(existsSync(join(m.themes, "synthryn-dark-custom.json"))).toBe(true);
    expect(m.view.frame()).toContain("Saved Synthryn Dark custom");
  });

  it("`/theme studio` opens it while any other word still switches theme", async () => {
    const m = await mount();
    await m.actions.run("theme.set", "studio");
    await m.settle();
    expect(m.view.frame()).toContain("Theme studio");
    expect(m.switched).toEqual([]);
    await m.keys("{Escape}");
    expect(m.view.frame()).not.toContain("Theme studio");
    await m.actions.run("theme.set", "paper");
    expect(m.switched).toEqual(["paper"]);
  });

  it("a bare `/theme` opens the theme picker instead of failing", async () => {
    const m = await mount();
    const opened: (string | undefined)[] = [];
    m.actions.register({
      id: "settings.open",
      title: "Settings",
      run: (id) => void opened.push(id),
    });
    expect(await m.actions.run("theme.set")).toEqual({ ok: true });
    expect(opened).toEqual(["themes"]);
    expect(m.switched).toEqual([]);
  });

  it("shows its own wording from the settings", async () => {
    const m = await mount({ studio: { title: "Colour lab", previewPrimary: "Go" } });
    await m.open();
    expect(m.view.frame()).toContain("Colour lab");
    expect(m.view.frame()).toContain("Go");
    expect(m.view.frame()).not.toContain("Approve");
  });
});
