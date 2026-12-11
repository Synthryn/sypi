// Keys: a rebound key works at once, is listed under its new chord, survives a relaunch, and resets.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./signin.mjs";
import { gotoTab } from "./settings.mjs";

const toml = (t) => readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");

const look = async (app) => JSON.stringify((await app.screen({ cells: true })).cells);

/** The theme changed: its name shows in a wide status bar, a narrow one has none, so the colours are compared. */
async function themeSwitched(app, before) {
  if (app.size.cols >= 80) return app.waitFor(/Midnight|Paper|Monochrome/u, { timeoutMs: 8000 });
  return app.waitFor((screen) => JSON.stringify(screen.cells) !== before, { timeoutMs: 8000 });
}

/** Opens Settings on the Keys tab with the Next theme row selected. */
async function keysTab(app) {
  await command(app, "/settings");
  await app.waitFor("Search settings");
  await gotoTab(app, "Hotkeys");
  await app.waitFor("Next theme");
  await app.expectStable();
}

export default [
  {
    id: "keys.rebind-live",
    area: "keys",
    title:
      "Rebinding Next theme in Settings works without a restart, shows in /keys, survives a relaunch and resets",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await keysTab(app);
      await t.step("capture Alt+J for Next theme and Save", async () => {
        await app.clickId("settings-row-keys.themeNext");
        await app.press("Enter");
        await app.press("Alt+j");
        await app.waitFor("unsaved", { timeoutMs: 5000 });
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
        expect(/themeNext = "alt\+j"/u.test(toml(t)), `not in settings.toml:\n${toml(t)}`);
      });
      await t.step("Alt+J switches the theme at once, Ctrl+T no longer does", async () => {
        await app.press("Esc");
        await app.expectFocused("composer-input");
        await app.expectStable();
        const before = await look(app);
        await app.press("Ctrl+T");
        await app.expectStable();
        expect((await look(app)) === before, "Ctrl+T still switched the theme");
        await app.press("Alt+j");
        await themeSwitched(app, before);
      });
      await t.step("/keys lists the new chord", async () => {
        await command(app, "/keys");
        await app.waitFor("Hotkeys", { timeoutMs: 8000 });
        await app.waitFor(/Alt\+J/u, { timeoutMs: 5000 });
        await app.press("Esc");
      });
      const second = await t.step("after a relaunch Alt+J is still the key", async () => {
        await app.close();
        const again = await ready(t);
        const before = await look(again);
        await again.press("Alt+j");
        await themeSwitched(again, before);
        return again;
      });
      await t.step("Reset on the row brings Ctrl+T back", async () => {
        await keysTab(second);
        await second.clickId("settings-row-keys.themeNext");
        await second.clickId("settings-reset");
        await second.clickId("settings-save");
        await second.waitFor("Saved", { timeoutMs: 8000 });
        await second.press("Esc");
        await second.waitFor("Message SyPi", { timeoutMs: 8000 });
        const before = await look(second);
        await second.press("Ctrl+T");
        await second.waitFor((screen) => JSON.stringify(screen.cells) !== before, {
          timeoutMs: 8000,
        });
      });
    },
  },
  {
    id: "keys.rebind-ctrl-c",
    area: "keys",
    title: "A Ctrl+C typed right after a key rebinding is saved still clears the draft",
    timeoutMs: 90000,
    async run(t) {
      const app = await ready(t);
      await app.type("precious draft");
      await app.waitFor("precious draft");
      await app.type("\x1b[44;5u"); // Ctrl+, has no legacy byte
      await app.waitFor("Search settings");
      await gotoTab(app, "Hotkeys");
      await app.waitFor("Next theme");
      await app.expectStable();
      await app.clickId("settings-row-keys.themeNext");
      await app.press("Enter");
      await app.press("Alt+j");
      await app.waitFor("unsaved", { timeoutMs: 5000 });
      await t.step("Esc and Ctrl+C right after Save reach the running app", async () => {
        await app.clickId("settings-save");
        await app.press("Esc");
        // ESC then ^C in one read is Alt+Ctrl+C to any terminal app: Ctrl+C waits for Esc to land.
        await app.waitGone("Search settings", { timeoutMs: 8000 });
        await app.press("Ctrl+C");
        await app.waitGone("precious draft", { timeoutMs: 8000 });
        await app.waitFor("Message SyPi", { timeoutMs: 8000 });
        expect(!app.exited, "Ctrl+C closed the app");
      });
    },
  },
];
