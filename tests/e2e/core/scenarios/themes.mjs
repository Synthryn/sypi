// Themes: /theme with live preview, the theme studio, contrast and rounded surfaces, Appearance settings.
import { expect } from "../lib/expect.mjs";
import { openSettings, tabTo } from "./settings.mjs";
import { command, ready, textOf } from "./signin.mjs";

const hex = (c) => (/^[0-9a-f]{6}$/iu.test(c ?? "") ? c : undefined);
const lum = (c) => {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].toSorted((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** The most common non-default background on the screen. */
function dominantBackground(screen) {
  const counts = new Map();
  for (const row of screen.cells)
    for (const [, len, , bg] of row) if (hex(bg)) counts.set(bg, (counts.get(bg) ?? 0) + len);
  return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0];
}

export default [
  {
    id: "themes.set",
    area: "themes",
    title: "/theme <id> and Ctrl+T repaint the whole app live and the status line names the theme",
    async run(t) {
      const app = await ready(t);
      const before = dominantBackground(await app.screen({ cells: true }));
      await t.step("/theme <id> switches at once and the status line names it", async () => {
        await command(app, "/theme paper");
        // A narrow bar has no theme segment: the repaint is the only evidence there.
        // the theme menu row also reads "Synthryn Paper": only the status line (last row) proves the switch
        if (app.size.cols >= 80)
          await app.waitFor((s) => /Paper/u.test(s.text.at(-1)), { timeoutMs: 8000 });
        else await app.waitFor((s) => dominantBackground(s) !== before, { timeoutMs: 8000 });
        await app.expectStable();
        const now = dominantBackground(await app.screen({ cells: true }));
        expect(
          now !== undefined && now !== before,
          `the app background did not change (${before} -> ${now})`,
        );
      });
      await t.step("Ctrl+T cycles to the next theme and repaints at once", async () => {
        const light = dominantBackground(await app.screen({ cells: true }));
        await app.press("Ctrl+t");
        await app.waitFor((s) => dominantBackground(s) !== light, { timeoutMs: 8000 });
        await app.expectStable();
        expect(
          !/Synthryn Paper/u.test((await app.screen()).text.at(-1)),
          "status line still names the old theme",
        );
      });
    },
  },
  {
    id: "themes.studio",
    area: "themes",
    title: "Settings > Appearance > Theme studio opens and its tokens are editable",
    async run(t) {
      const app = await ready(t);
      await command(app, "/settings");
      await app.waitFor("Search settings");
      await t.step("the Theme studio entry is on the Appearance tab", () =>
        app.waitFor("Theme studio"),
      );
      await t.step("clicking it opens the studio", async () => {
        await app.clickId("themes-studio-open");
        await app.waitFor(/Colou?rs?|Tokens|Studio/u, { timeoutMs: 8000 });
        const text = await textOf(app);
        expect(
          /Theme studio|Studio/u.test(text) && /colou?r/iu.test(text),
          "no colour editor in the studio",
        );
      });
    },
  },
  {
    id: "themes.contrast",
    area: "themes",
    title: "Text has readable contrast against the app background and sheets are rounded",
    async run(t) {
      const app = await ready(t);
      await t.step("body text reaches 4.5:1 against the background", async () => {
        const screen = await app.screen({ cells: true });
        const bg = dominantBackground(screen);
        expect(bg !== undefined, "no explicit app background");
        // The status line fills in its folder after the composer shows.
        await app.waitFor(t.fixture.workspace);
        const hit = (await app.find(t.fixture.workspace))[0];
        const fg = (await app.cellsOf({ text: hit.text }))[0].fg;
        expect(hex(fg) !== undefined, `foreground ${fg} is not a colour`);
        expect(
          ratio(fg, bg) >= 4.5,
          `contrast of text ${fg} on ${bg} is only ${ratio(fg, bg).toFixed(1)}:1`,
        );
      });
      await t.step("the foreground surface stands off the background", async () => {
        const screen = await app.screen({ cells: true });
        const row = screen.cells[(await app.find("Message SyPi"))[0].row];
        const bgs = new Set(row.map((run) => run[3]).filter(hex));
        expect(bgs.size >= 2, "composer shares the app background: no surface contrast");
        const [a, b] = [...bgs];
        expect(ratio(a, b) >= 1.1, `composer surface ${a} vs ${b} is indistinguishable`);
      });
      await t.step("sheets have rounded corners", async () => {
        await command(app, "/login");
        await app.waitFor("Search providers");
        expect((await textOf(app)).includes("╭"), "the sheet has no rounded corner glyph");
      });
    },
  },
  {
    id: "themes.appearance",
    area: "themes",
    title: "Changing Density in Layout settings changes the live layout; Save writes it",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await tabTo(app, "Layout");
      const gap = async () =>
        (await app.find("Density"))[0].row - (await app.find("Spacing"))[0].row;
      const before = await gap();
      await t.step("select Density and change it", async () => {
        await app.waitFor("Density");
        await app.press("Right");
        await app.waitFor("unsaved", { timeoutMs: 5000 });
      });
      await t.step("the settings screen itself re-lays out, and Save keeps it", async () => {
        await app.expectStable();
        const after = await gap();
        // A small window uses the compact density whatever is chosen (responsive.autoCompact), so rows keep their spacing.
        expect(
          app.size.cols < 80 || after !== before,
          `Spacing->Density spacing is unchanged (${before}) after switching density`,
        );
        await app.clickId("settings-save");
        await app.waitFor("Saved");
      });
    },
  },
];
