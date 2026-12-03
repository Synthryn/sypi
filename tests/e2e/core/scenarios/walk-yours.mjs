// WALKTHROUGH.md parts 3 and 4: making SyPi yours: the theme picker and the theme studio.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./signin.mjs";

const hex = (c) => (/^[0-9a-f]{6}$/iu.test(c ?? "") ? c : undefined);
/** The app's canvas: the first explicit background in the header row, which no sheet or page covers. */
function canvasOf(screen) {
  for (const row of screen.cells.slice(0, 3)) for (const [, , , bg] of row) if (hex(bg)) return bg;
  return undefined;
}

/** Taps the button whose label is `label` (the last such row: footers sit below the body). */
async function tapButton(app, label) {
  const hits = await app.find(label);
  expect(hits.length > 0, `no "${label}" button on screen`);
  await app.tap({ text: label, row: hits.at(-1).row });
  await app.expectStable(undefined, { ms: 400 });
}

export default [
  {
    id: "walk.theme-picker",
    area: "walk",
    title:
      "17.1 /theme opens the picker with Dark and Light groups; Down previews live, Esc drops the preview, Enter keeps it until Revert",
    async run(t) {
      const app = await ready(t);
      const before = canvasOf(await app.screen({ cells: true }));
      await command(app, "/theme");
      await t.step("both groups are listed with the current theme marked", async () => {
        await app.waitFor("Search themes");
        await app.waitFor("Dark (25)");
        await app.waitFor("selected");
        await app.expectStable(undefined, { ms: 500 });
      });
      await t.step("moving down through the Light group previews it live", async () => {
        for (let i = 0; i < 26; i += 1) await app.press("Down");
        await app.waitFor("Synthryn Paper");
        await app.waitFor((screen) => canvasOf(screen) !== before, { timeoutMs: 8000 });
      });
      await t.step("Enter keeps a previewed theme and Revert puts the old one back", async () => {
        await app.press("Enter");
        await app.expectStable(undefined, { ms: 500 });
        await app.press("Esc"); // leaves the picker; the kept theme stays on until it is saved or reverted
        await app.expectStable(undefined, { ms: 500 });
        expect(canvasOf(await app.screen({ cells: true })) !== before, "Enter dropped the theme");
        await tapButton(app, "Revert");
        await app.waitFor((screen) => canvasOf(screen) === before, { timeoutMs: 8000 });
      });
      await t.step("Esc drops the preview", async () => {
        await app.clickId("button-close");
        await app.waitGone("Themes and appearance");
        await command(app, "/theme");
        await app.waitFor("Dark (25)");
        await app.expectStable(undefined, { ms: 500 });
        for (let i = 0; i < 26; i += 1) await app.press("Down");
        await app.waitFor((screen) => canvasOf(screen) !== before, { timeoutMs: 8000 });
        await app.press("Esc");
        await app.waitFor((screen) => canvasOf(screen) === before, { timeoutMs: 8000 });
      });
    },
  },
  {
    id: "walk.studio",
    area: "walk",
    title:
      "17.3 /studio: edit a colour, Save writes a custom theme, Reset restores the token, Duplicate makes a copy",
    async run(t) {
      const app = await ready(t);
      await command(app, "/studio");
      await t.step("keys typed right after it opens land in the Colour field", async () => {
        await app.waitFor(/Colou?r\s+│?#1a1a1f/u);
        for (let i = 0; i < 7; i += 1) await app.press("Backspace");
        await app.type("#202030");
        await app.waitFor(/Colou?r\s+│#202030/u, { timeoutMs: 8000 });
      });
      await t.step("typing a colour edits the selected token", async () => {
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Enter");
        await app.waitFor(/canvas\s+edited\s+#202030/u, { timeoutMs: 8000 });
      });
      await t.step("Save writes it as a custom theme beside the built-in", async () => {
        await tapButton(app, "Save");
        // The notice is pinned above the buttons, so it is on screen without scrolling, even on a phone.
        await app.waitFor(/Saved/u, { timeoutMs: 8000 });
        const file = join(t.fixture.home, "themes", "synthryn-dark-custom.json");
        await app.waitFor(() => existsSync(file), { timeoutMs: 8000 });
        expect(readFileSync(file, "utf8").includes("202030"), "the saved theme lacks the edit");
      });
      await t.step("Reset puts the token back to its derived colour", async () => {
        await tapButton(app, "Reset");
        await app.waitFor(/canvas\s+derived\s+#1a1a1f/u, { timeoutMs: 8000 });
      });
      await t.step("Duplicate makes an editable copy named after the original", async () => {
        await tapButton(app, "Duplicate");
        await app.waitFor("Based on");
        await app.waitFor(/Name\s+Synthryn Dark.* copy/u);
      });
    },
  },
  {
    id: "walk.command-approval",
    area: "walk",
    title:
      "7.3 Settings > Runtime > Tools > Command approval: Right steps through Always ask, Auto-approve, Approve all and Revert goes back to Always ask",
    async run(t) {
      const app = await ready(t);
      await command(app, "/settings");
      await app.waitFor("Search settings");
      await app.expectStable();
      await t.step("searching finds the setting with its explanation", async () => {
        await app.clickId("settings-search");
        await app.type("runtime.commandApproval");
        await app.waitFor("Command approval", { timeoutMs: 8000 });
        await app.waitFor(/no command asks/u, { timeoutMs: 8000 });
      });
      await t.step("the row steps through the three modes", async () => {
        await app.press("Down"); // from the search field onto the row
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Right");
        await app.waitFor(/auto-approve/u, { timeoutMs: 5000 });
        await app.press("Right");
        await app.waitFor(/approve-all/u, { timeoutMs: 5000 });
      });
      await t.step("Revert puts Always ask back", async () => {
        await tapButton(app, "Revert");
        await app.waitFor(/always-ask/u, { timeoutMs: 5000 });
      });
    },
  },
];
