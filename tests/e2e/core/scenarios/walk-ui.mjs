// WALKTHROUGH.md steps 9.1, 11.1, 12.1 and 18.2-18.3: the slash menu, the status line over a turn,
// the dialogs' shared frame and keyboard-only use, each at the wide and the phone-portrait size.
import { realpathSync } from "node:fs";
import { expect } from "../lib/expect.mjs";
import { approval, command, ready, send } from "./kit.js";
import { gotoTab } from "./settings.mjs";

const SIZES = [
  [150, 44],
  [45, 60],
];
const sleepStep = {
  tool: "command",
  args: {
    // The runtime refuses a symlinked executable, and /bin/sleep is one on some hosts.
    executable: realpathSync("/bin/sleep"),
    argv: ["30"],
    cwd: ".",
    why: "wait",
    background: false,
  },
};

/** The slash menu's rows: the text between the box's side borders, on the lines between its top and bottom edges. */
const menuRows = (screen) => {
  const top = screen.text.findIndex((line) => /╭/u.test(line));
  const bottom = screen.text.findIndex((line, i) => i > top && /╰/u.test(line));
  if (top < 0 || bottom < 0) return [];
  return screen.text
    .slice(top + 1, bottom)
    .map((line) => line.slice(line.indexOf("│"), line.lastIndexOf("│") + 1));
};

export default [
  {
    id: "walk.slash-menu",
    area: "walk",
    title:
      "9.1 Typing / lists commands one per row with an icon each, typing narrows the list, a plugin command has its icon too",
    fixture: { plugins: ["goal"], calm: true },
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await t.step(`${cols}x${rows}: one row per command, each led by an icon`, async () => {
          await app.type("/");
          // A settled frame: the box's top and bottom edges and its first row are all painted.
          const lines = await app.waitFor((s) =>
            !s.live && menuRows(s).length >= 5 ? menuRows(s) : undefined,
          );
          expect(lines.length >= 5, `only ${lines.length} rows in the menu`);
          for (const line of lines) {
            expect(/^│\s*\S\s{2}\/\S/u.test(line), `a row without an icon and a command: ${line}`);
          }
        });
        await t.step(
          `${cols}x${rows}: typing narrows it and the plugin command shows`,
          async () => {
            await app.type("go");
            await app.waitFor(/↗\s+\/goal/u, { timeoutMs: 8000 });
            const narrowed = menuRows(await app.screen());
            expect(!narrowed.some((l) => l.includes("/theme")), "/theme still listed for /go");
            await app.press("Esc");
            for (let i = 0; i < 4; i += 1) await app.press("Backspace");
            await app.waitGone(/↗\s+\/goal/u);
          },
        );
      }
    },
  },
  {
    id: "walk.status-turn",
    area: "walk",
    title:
      "11.1 The status line reads idle at rest, running while a turn waits for approval, and idle again after the turn",
    fixture: { scripts: { "run sleep": { steps: [sleepStep], final: "Done it." } } },
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await t.step(`${cols}x${rows}: at rest`, () => app.waitFor(/idle/u, { timeoutMs: 8000 }));
        await t.step(`${cols}x${rows}: during a turn`, async () => {
          await send(app, "please run sleep");
          await approval(app);
          await app.waitFor(/running/u, { timeoutMs: 8000 });
          expect(!/idle/u.test(await app.text()), "the status line says idle during a turn");
        });
        await t.step(`${cols}x${rows}: back at rest after a deny`, async () => {
          await app.clickId("approval-deny");
          await app.waitFor(/idle/u, { timeoutMs: 30000 });
          await app.waitFor("Message SyPi");
        });
      }
    },
  },
  {
    id: "walk.modals-alike",
    area: "walk",
    title:
      "12.1 Status, model picker, sign-in, keys and permissions share one frame: a same-sized close icon on the screen, full screen on a phone, Esc closes",
    timeoutMs: 170000,
    async run(t) {
      const app = await ready(t);
      const modals = [
        ["/status", "Connections"],
        ["/model", "Search models"],
        ["/login", "Search providers"],
        ["/keys", "Hotkeys"],
        ["/permissions", "Permissions"],
      ];
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        const closes = [];
        for (const [slash, marker] of modals) {
          await t.step(`${cols}x${rows}: ${slash}`, async () => {
            await command(app, slash);
            await app.waitFor(marker, { timeoutMs: 15000 });
            await app.expectStable(undefined, { ms: 500 });
            const close = await app.boundsOf("modal-close");
            expect(
              close.col + close.width <= cols && close.row >= 0 && close.row + close.height <= rows,
              `${slash}: the close icon is off screen at ${JSON.stringify(close)}`,
            );
            // Status holds its seven rows as a card; the long modals fill a phone, so only they share a place.
            closes.push(slash === "/status" ? { ...close, fits: true } : close);
            await app.press("Esc");
            await app.waitGone(marker, { timeoutMs: 8000 });
          });
        }
        await t.step(
          `${cols}x${rows}: the close icons are one size${cols < 80 ? " and in one place" : ""}`,
          () => {
            expect(
              new Set(closes.map((c) => `${c.width}x${c.height}`)).size === 1,
              `sizes differ: ${JSON.stringify(closes)}`,
            );
            if (cols < 80)
              expect(
                new Set(closes.filter((c) => !c.fits).map((c) => `${c.col},${c.row}`)).size === 1,
                `phone modals differ: ${JSON.stringify(closes)}`,
              );
          },
        );
      }
    },
  },
  {
    id: "walk.keys-palette",
    area: "walk",
    title:
      "18.2 / 18.3 A rebound key shows in the palette next to its command, and composer, palette and a dialog work with the keyboard alone",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await t.step("rebind Next theme to Alt+J", async () => {
        await command(app, "/settings");
        await app.waitFor("Search settings");
        await gotoTab(app, "Hotkeys");
        await app.waitFor("Next theme");
        await app.clickId("settings-row-keys.themeNext");
        await app.press("Enter");
        await app.press("Alt+j");
        await app.waitFor("unsaved", { timeoutMs: 5000 });
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
        await app.press("Esc");
        await app.expectFocused("composer-input");
      });
      await t.step("the palette lists Next theme with Alt+J", async () => {
        await app.type("\x0b");
        await app.waitFor("Type a command, session or setting");
        await app.expectFocused("palette-search"); // keys typed before the field has focus act on a row
        await app.type("Next theme");
        await app.waitFor(app.size.cols >= 80 ? /Next theme.*Alt\+J/u : "Next theme", {
          timeoutMs: 8000,
        }); // a phone row has no room for the chord
        await app.press("Esc");
        // Ctrl+K sent before the focus is back on the composer is dropped, with no palette flash.
        await app.expectFocused("composer-input");
      });
      await t.step("keyboard only: palette to /keys and back to the composer", async () => {
        await app.type("\x0b");
        await app.waitFor("Type a command, session or setting");
        await app.expectFocused("palette-search"); // keys typed before the field has focus act on a row
        await app.type("Hotkeys");
        await app.expectStable(undefined, { ms: 600 }); // Enter runs the top row once the list has narrowed
        await app.press("Enter");
        await app.waitFor("Hotkeys", { timeoutMs: 8000 });
        await app.press("Esc");
        await app.waitGone("Hotkeys");
        await app.expectFocused("composer-input");
      });
      await t.step("a fast typist: Ctrl+K and typing at once reach the search field", async () => {
        await app.type("\x0b");
        await app.type("hotkeys"); // no wait for focus: no key may run a row or be lost
        await app.waitFor("hotkeys", { timeoutMs: 8000 }); // the query, not the row
        await app.expectStable(undefined, { ms: 600 }); // Enter runs the top row once the list has narrowed
        await app.expectFocused("palette-search"); // still open: no typed key ran a row
        await app.press("Enter");
        await app.waitIdGone("palette-search");
        await app.waitFor("Hotkeys", { timeoutMs: 8000 }); // the page the top row opens
        await app.press("Esc");
        await app.waitGone("Hotkeys");
        await app.waitFor("Message SyPi"); // no typed key leaked into the composer
        await app.expectFocused("composer-input");
      });
      await t.step("Reset: the palette lists Ctrl+T again", async () => {
        await command(app, "/settings");
        await app.waitFor("Search settings");
        await gotoTab(app, "Hotkeys");
        await app.clickId("settings-row-keys.themeNext");
        await app.clickId("settings-reset");
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
        await app.press("Esc");
        await app.expectFocused("composer-input");
        await app.type("\x0b");
        await app.expectFocused("palette-search");
        await app.type("Next theme");
        await app.waitFor(app.size.cols >= 80 ? /Next theme.*Ctrl\+T/u : "Next theme", {
          timeoutMs: 8000,
        });
        await app.press("Esc");
      });
    },
  },
];
