// Keys: a rebound key works at once, is listed under its new chord, survives a relaunch, and resets.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./signin.mjs";

const toml = (t) => readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");

/** Opens Settings on the Keys tab with the Next theme row selected. */
async function keysTab(app) {
  await command(app, "/settings");
  await app.waitFor("Search settings");
  await app.clickId("settings-tab-keys");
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
        await app.waitFor("Message SyPi", { timeoutMs: 8000 });
        await app.press("Ctrl+T");
        await app.expectStable();
        expect(!/Paper|Midnight/u.test(await app.text()), "Ctrl+T still switched the theme");
        await app.press("Alt+j");
        await app.waitFor(/Midnight|Paper|Monochrome/u, { timeoutMs: 8000 });
      });
      await t.step("/keys lists the new chord", async () => {
        await command(app, "/keys");
        await app.waitFor("Keyboard shortcuts", { timeoutMs: 8000 });
        await app.waitFor(/Alt\+J/u, { timeoutMs: 5000 });
        await app.press("Esc");
      });
      const second = await t.step("after a relaunch Alt+J is still the key", async () => {
        await app.close();
        const again = await ready(t);
        await again.press("Alt+j");
        await again.waitFor(/Midnight|Paper|Monochrome/u, { timeoutMs: 8000 });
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
        const before = await second.text();
        await second.press("Ctrl+T");
        await second.waitFor((screen) => screen.text.join("\n") !== before, { timeoutMs: 8000 });
      });
    },
  },
];
