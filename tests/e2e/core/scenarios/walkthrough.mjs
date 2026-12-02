// WALKTHROUGH.md sections 10 to 12 done the way a person does them: a background job and /jobs,
// the status line editor (presets, segments, live preview), and Esc / × on every kind of modal.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { approval, command, ready, send } from "./kit.js";

const sleepStep = {
  tool: "command",
  args: {
    // The runtime refuses a symlinked executable, and /bin/sleep is one on some hosts.
    executable: realpathSync("/bin/sleep"),
    argv: ["30"],
    cwd: ".",
    why: "wait in the background",
    background: true,
  },
};

const settingsOpen = async (app) => {
  await command(app, "/settings");
  await app.waitFor("Search settings");
  await app.expectStable();
};

export default [
  {
    id: "walk.jobs-cancel",
    area: "walk",
    title:
      "10.1 A background job shows in the tray, the status line and /jobs, and Cancel stops it",
    fixture: { scripts: { "run sleep": { steps: [sleepStep], final: "Started it." } } },
    async run(t) {
      const app = await ready(t);
      await send(app, "please run sleep");
      await approval(app);
      await app.clickId("approval-once");
      await app.waitFor("Started it.", { timeoutMs: 30000 });
      await t.step("the job is listed as running with its command", async () => {
        await app.waitFor(/sleep 30/u);
        await app.waitFor(/running/u);
      });
      await t.step("/jobs opens the job and shows its state", async () => {
        await command(app, "/jobs");
        await app.waitFor("Job", { timeoutMs: 8000 });
        await app.waitFor("No output yet.", { timeoutMs: 8000 });
      });
      await t.step("Cancel stops it: the job reads cancelled, nothing runs on", async () => {
        const [stop] = await app.find({ text: "■", nth: 0 });
        expect(stop, "no cancel control on the job");
        await app.click({ text: "■", nth: 0 });
        await app.waitFor(/cancelled/iu, { timeoutMs: 15000 });
        await app.expectStable(undefined, { ms: 500 });
        expect(!/running · \d+s/u.test(await app.text()), "the job still shows as running");
      });
      await t.step("the composer is still usable", () => app.waitFor("Message SyPi"));
    },
  },
  {
    id: "walk.statusline-editor",
    area: "walk",
    title:
      "11.2 Status line editor: a preset changes the live preview, Save writes it and the real bar follows",
    async run(t) {
      const app = await ready(t);
      const wide = app.size.cols >= 100;
      await settingsOpen(app);
      await t.step("Alt+S opens the editor with presets and a live preview", async () => {
        await app.press("Alt+S");
        await app.waitFor("Presets");
        await app.waitFor("Preview");
        await app.waitFor("Developer");
      });
      await t.step("the Minimal preset drops the theme from the preview and the bar", async () => {
        if (wide) await app.waitFor((s) => s.text.join("\n").match(/Synthryn/gu)?.length === 2);
        await app.click("Minimal");
        // preview shows the staged bar; the real bar behind still has the saved one until Save
        if (wide) await app.waitFor((s) => s.text.join("\n").match(/Synthryn/gu)?.length === 1);
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
        if (wide) await app.waitFor((s) => !s.text.join("\n").includes("Synthryn"));
      });
      await t.step("it is on disk", () => {
        const toml = readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
        expect(
          /statusline\.right\s*=\s*"run"|right\s*=\s*"run"/u.test(toml),
          `not saved:\n${toml}`,
        );
      });
      await t.step("Esc leaves the editor and the bar keeps runtime and workspace", async () => {
        await app.press("Esc");
        await app.press("Esc");
        await app.waitGone("Search settings");
        await app.waitFor(/✓ runtime/u);
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "walk.statusline-narrow",
    area: "walk",
    title: "11.3 Narrowing the window drops status segments gracefully, widening brings them back",
    async run(t) {
      const app = await ready(t);
      if (app.size.cols < 100) return; // already narrow: nothing to drop
      await app.waitFor(/Synthryn/u);
      await app.resize(45, 60);
      await t.step("the theme goes first, the runtime stays", async () => {
        await app.waitGone(/Synthryn/u);
        await app.waitFor(/✓ runtime/u);
      });
      await app.resize(150, 44);
      await app.waitFor(/Synthryn/u);
    },
  },
  {
    id: "walk.modal-close",
    area: "walk",
    title:
      "12.2 Settings (search clears first, then closes) and the model picker close with Esc and with the ×",
    async run(t) {
      const app = await ready(t);
      await t.step("settings: first Esc clears the search, the second closes", async () => {
        await settingsOpen(app);
        await app.clickId("settings-search");
        await app.type("density");
        await app.waitFor("Density");
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
        await app.waitFor("Search settings");
        await app.press("Esc");
        await app.waitGone("Search settings");
      });
      await t.step("settings: the × closes it", async () => {
        await settingsOpen(app);
        await app.clickId("button-close");
        await app.waitGone("Search settings");
      });
      await t.step("model picker: Esc closes it", async () => {
        await command(app, "/model");
        await app.waitFor("Search models");
        await app.press("Esc");
        await app.waitGone("Search models");
      });
      await t.step("model picker: the × closes it", async () => {
        await command(app, "/model");
        await app.waitFor("Search models");
        await app.clickId("modal-close");
        await app.waitGone("Search models");
        await app.waitFor("Message SyPi");
      });
    },
  },
];
