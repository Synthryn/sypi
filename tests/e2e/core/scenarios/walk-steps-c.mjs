// WALKTHROUGH.md steps 16-20 that no other walk file does the way a person does: Settings sections,
// light theme, Studio delete, Appearance persistence, Extensions heavy flag and reinstall.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { fileURLToPath } from "node:url";
import { approval, command, installed, ready, send, text, writeStep } from "./kit.js";
import { gotoTab } from "./settings.mjs";

const toml = (t) => readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
/** Text that may wrap at a narrow size: the screen's lines joined by spaces. */
const flat = (pattern) => (screen) => pattern.test(screen.text.join(" ").replace(/\s+/gu, " "));

async function openSettings(app) {
  await command(app, "/settings");
  await app.waitFor("Search settings");
  await app.expectStable();
}
/** Searches for `query` and moves the selection onto the row of setting `id` (the footer names the selected one). */
async function pickRow(app, query, id) {
  await app.clickId("settings-search");
  for (let i = 0; i < 40; i += 1) await app.press("Backspace");
  await app.type(query);
  await app.waitId(`settings-row-${id}`, { timeoutMs: 8000 });
  await app.expectStable(undefined, { ms: 400 });
  const selected = flat(new RegExp(`${id.replace(".", "\\.")} \\|`, "u"));
  for (let i = 0; i < 8 && !selected(await app.screen()); i += 1) {
    await app.press("Down");
    await app.expectStable(undefined, { ms: 250 });
  }
  await app.waitFor(selected, { timeoutMs: 8000 });
}

const lum = (c) => {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = Number.parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ok = (c) => /^[0-9a-f]{6}$/iu.test(c ?? "");
/** Fails when the first cell of `target` is below `min`:1 against its own background. */
async function readable(app, target, what, min = 4.5) {
  const [cell] = await app.cellsOf(target);
  expect(ok(cell.fg) && ok(cell.bg), `${what}: no explicit colours (${cell.fg} on ${cell.bg})`);
  const [hi, lo] = [lum(cell.fg), lum(cell.bg)].toSorted((a, b) => b - a);
  const ratio = (hi + 0.05) / (lo + 0.05);
  expect(
    ratio >= min,
    `${what}: ${cell.fg} on ${cell.bg} is ${ratio.toFixed(1)}:1, below ${min}:1`,
  );
}
const scripts = {
  "code reply": text("Here is code:\n\n```js\nconst paperCode = 1;\n```\n\nDone."),
  "write out": { steps: [writeStep("out.txt", "hello from model\n")], final: "Wrote it." },
};

/** Taps the button labelled `label` (the last such row: the footer sits below the body). */
async function tapButton(app, label) {
  const hits = await app.find(label);
  expect(hits.length > 0, `no "${label}" button on screen`);
  await app.tap({ text: label, row: hits.at(-1).row });
  await app.expectStable(undefined, { ms: 400 });
}

const header = async (a) => (await a.screen()).text.slice(0, 3).join("\n");

export default [
  {
    id: "walk.steps-settings-behaviour",
    area: "walk",
    title:
      "16.1 Behaviour: a row shows its help text, a click then Enter flips it and marks it unsaved, Reset takes it back",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      {
        await t.step("help text, flip, Reset", async () => {
          await pickRow(app, "Confirm forgetting", "memory.confirmForget");
          await app.waitFor(flat(/Ask before a memory is forgotten/u), { timeoutMs: 8000 });
          await app.press("Enter");
          await app.waitFor("unsaved", { timeoutMs: 8000 });
          await app.clickId("settings-reset");
          await app.waitGone("unsaved", { timeoutMs: 8000 });
        });
      }
    },
  },
  {
    id: "walk.steps-settings-models",
    area: "walk",
    title:
      "16.2 Models: every role is listed with its help, Enter opens the picker for the role, choosing a model marks it unsaved and Reset goes back to Same as default",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await gotoTab(app, "Models");
      {
        await t.step("pick a model for a role, then Reset", async () => {
          await app.waitFor("Roles");
          await app.clickId("settings-row-modelRoles.fast");
          await app.press("Enter");
          await app.waitFor("Model for Fast", { timeoutMs: 8000 });
          await app.expectStable(undefined, { ms: 400 });
          await app.press("Down");
          await app.press("Enter");
          // Choosing writes the binding at once: the row names the model and its source.
          await app.waitFor(/Fast\s+fake-model/u, { timeoutMs: 8000 });
          await app.waitFor(flat(/modelRoles\.fast \| set in global settings\.toml/u), {
            timeoutMs: 8000,
          });
          expect(/fake-model/u.test(toml(t)), `binding not in settings.toml:\n${toml(t)}`);
          await app.clickId("settings-reset");
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          await app.waitFor(/Fast\s+Same as default/u, { timeoutMs: 8000 });
          expect(!/fake-model/u.test(toml(t)), `binding still in settings.toml:\n${toml(t)}`);
        });
      }
    },
  },

  {
    id: "walk.steps-settings-links",
    area: "walk",
    title:
      "16.4 Agents > Meta addresses: Link addresses turns off, saves to the file and Reset turns it back on",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      {
        await t.step("off, save, reset, save", async () => {
          await pickRow(app, "Link addresses", "addresses.links");
          await app.press("Enter");
          await app.waitFor("unsaved", { timeoutMs: 8000 });
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          expect(/links = false/u.test(toml(t)), `not saved:\n${toml(t)}`);
          await app.clickId("settings-reset");
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          await app.waitFor(() => !/links = false/u.test(toml(t)), { timeoutMs: 8000 });
        });
      }
    },
  },

  {
    id: "walk.steps-theme-paper",
    area: "walk",
    title:
      "17.2 Paper (light): chat text, code, a diff, a modal's text and its border stay readable against their backgrounds",
    timeoutMs: 150000,
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await command(app, "/theme paper");
      await app.expectStable();
      await send(app, "please code reply");
      await app.waitFor("Done.", { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 600 });
      await t.step("chat: your message, the reply and code", async () => {
        const [mine] = await app.cellsOf("please code reply");
        expect(lum(mine.bg) > 0.5, `the theme is not light: your message sits on ${mine.bg}`);
        await readable(app, "please code reply", "your message");
        await readable(app, "Here is code:", "the reply");
        await readable(app, "paperCode", "code");
      });
      await send(app, "please write out");
      await approval(app);
      await app.clickId("approval-once");
      await app.waitFor("Wrote it.", { timeoutMs: 30000 });
      await command(app, "/changes");
      await app.waitFor("hello from model");
      await t.step("diff: the added line", async () => {
        await readable(app, "hello from model", "added diff line", 3);
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
      await t.step("modal: heading, rows and border", async () => {
        await command(app, "/keys");
        await app.waitFor("Keyboard shortcuts");
        await app.expectStable(undefined, { ms: 500 });
        await readable(app, "Keyboard shortcuts", "modal heading");
        await readable(app, "Search", "modal field", 3);
        await readable(app, "╭", "modal border", 1.5);
        await app.press("Esc");
      });
    },
  },

  {
    id: "walk.steps-studio-delete",
    area: "walk",
    title:
      "17.3 /studio: Save writes '<name> custom' and leaves the built-in alone, Delete asks again, then removes the custom theme from disk",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      const file = join(t.fixture.home, "themes", "synthryn-dark-custom.json");
      await command(app, "/studio");
      await app.waitFor(/Colou?r\s+│?#1a1a1f/u);
      await t.step("an edit saved becomes a custom theme", async () => {
        for (let i = 0; i < 7; i += 1) await app.press("Backspace");
        await app.type("#202030");
        await app.waitFor(/Colou?r\s+│#202030/u, { timeoutMs: 8000 });
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Enter");
        await app.waitFor(/canvas\s+edited\s+#202030/u, { timeoutMs: 8000 });
        await tapButton(app, "Save");
        await app.waitFor(() => existsSync(file), { timeoutMs: 8000 });
        await app.waitFor(flat(/Saved/u), { timeoutMs: 8000 });
        await app.waitFor(flat(/Name\s+Synthryn Dark custom/u), { timeoutMs: 8000 });
      });
      await t.step("Delete asks first, then removes the file", async () => {
        await tapButton(app, "Delete");
        await app.waitFor("Delete for good?", { timeoutMs: 8000 });
        expect(existsSync(file), "the first press already deleted it");
        await tapButton(app, "Delete for good?");
        await app.waitFor(flat(/Deleted Synthryn Dark custom/u), { timeoutMs: 8000 });
        await app.waitFor(() => !existsSync(file), { timeoutMs: 8000 });
      });
    },
  },

  {
    id: "walk.steps-appearance-persist",
    area: "walk",
    title:
      "17.4 Density and Icon pack: each applies when set, saves to the file, and is still in force after a restart",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await t.step("both are set and saved", async () => {
        expect((await header(app)).includes("◆"), "the unicode header glyph is missing at rest");
        await openSettings(app);
        await pickRow(app, "Icon pack", "appearance.icons");
        await app.press("Enter");
        await app.expectStable(undefined, { ms: 400 }); // the editor takes focus a frame after it opens
        for (let i = 0; i < 10; i += 1) await app.press("Backspace");
        await app.type("ascii");
        await app.press("Enter");
        await app.waitFor("unsaved", { timeoutMs: 8000 });
        await pickRow(app, "Density", "layout.density");
        await app.expectStable(undefined, { ms: 400 });
        await app.press("Enter"); // a choice row steps to its next value
        await app.waitFor(flat(/Density (unsaved )?Compact/u), { timeoutMs: 8000 });
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
        const file = toml(t);
        expect(/icons = "ascii"/u.test(file), `icons not saved:\n${file}`);
        expect(/density = "compact"/u.test(file), `density not saved:\n${file}`);
        await app.clickId("button-close");
        await app.waitId("composer-input");
        await app.waitFor(async () => !(await header(app)).includes("◆"), { timeoutMs: 8000 });
      });
      await t.step("after a restart the choices are still on", async () => {
        await app.close();
        const again = await ready(t);
        expect(!(await header(again)).includes("◆"), "the icon pack was forgotten");
        await openSettings(again);
        await pickRow(again, "Density", "layout.density");
        await again.waitFor(flat(/Density\s+Compact/u), { timeoutMs: 8000 });
        expect(!(await again.text()).includes("unsaved"), "Density shows as unsaved");
      });
    },
  },

  {
    id: "walk.steps-extensions-heavy",
    area: "walk",
    title:
      "19.1 Extensions: a running card has no Heavy flag at the default limits, and lowering Heavy memory in Settings flags it",
    timeoutMs: 150000,
    fixture: { plugins: ["init"], calm: true },
    async run(t) {
      const app = await ready(t);
      const open = async () => {
        await command(app, "/extensions");
        await app.waitFor(/Memory \d+ MB\s+CPU \d+%/u, { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 1000 });
      };
      await t.step("at the default limits nothing is Heavy", async () => {
        await open();
        expect(!/Heavy/u.test(await app.text()), "a small plugin is flagged Heavy");
        await app.press("Esc");
        await app.waitId("composer-input");
      });
      await t.step("a 1 MB limit flags the running plugin", async () => {
        await openSettings(app);
        await pickRow(app, "Heavy memory", "extensions.heavyMemoryMb");
        await app.press("Enter");
        await app.expectStable(undefined, { ms: 400 });
        for (let i = 0; i < 6; i += 1) await app.press("Backspace");
        await app.type("1");
        await app.press("Enter");
        await app.waitFor("unsaved", { timeoutMs: 8000 });
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
        await app.clickId("button-close");
        await app.waitId("composer-input");
        await open();
        await app.waitFor("Heavy", { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "walk.steps-extensions-reinstall",
    area: "walk",
    title:
      "19.3 Extensions: a package removed with Yes leaves the list and installing the same folder again lists it enabled",
    timeoutMs: 170000,
    async run(t) {
      const app = await ready(t);
      const install = async () => {
        await app.clickId("extensions-path");
        await app.type(fileURLToPath(new URL("../../../../plugins/heartbeat", import.meta.url)));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await app.clickId("extension-review-confirm");
        await installed(app);
        await app.waitFor(/heartbeat\s+v\S+\s+enabled/u, { timeoutMs: 40000 });
      };
      await command(app, "/extensions");
      await app.waitId("extensions-path");
      await t.step("install it", install);
      await t.step("remove it", async () => {
        await app.waitFor(/Memory \d+/u, { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
        await app.clickId("extension-remove-heartbeat");
        await app.clickId("extension-remove-yes-heartbeat");
        await app.waitFor("No extensions installed.", { timeoutMs: 20000 });
      });
      await t.step("install it again", async () => {
        await app.expectStable(undefined, { ms: 800 });
        await install();
      });
    },
  },
];
