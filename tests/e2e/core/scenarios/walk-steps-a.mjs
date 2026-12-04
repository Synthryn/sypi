// WALKTHROUGH.md step 8.5 beyond the Decline path the other walk files cover: what each choice on a
// proposed settings change does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { ready, send } from "./kit.js";
import { command, signInAnthropic, startFakeAnthropic, textOf } from "./signin.mjs";

const change = (path, content) => ({
  tool: "write",
  args: { path, mode: "create", expectedRevision: "target-absent", content },
});
const scripts = {
  "Switch theme for now": {
    steps: [change("@settings/theme.id", "paper")],
    final: "Theme switched for now.",
  },
  "Keep a theme for good": {
    steps: [change("@settings/theme.id/save", "midnight")],
    final: "Theme kept for good.",
  },
};
const toml = (t) => readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");

/** Waits out the card's press guard (set to its minimum below), then taps the choice. */
async function choose(app, label) {
  await app.waitFor("Setting change", { timeoutMs: 30000 });
  await app.waitFor(label);
  await app.expectStable(label, { ms: 600 });
  const [row] = await app.find(label);
  await app.tap({ text: label, row: row.row });
}

export default [
  {
    id: "walk.steps-settings-apply",
    area: "walk",
    title:
      "8.5 A proposed theme change offers Decline / Until SyPi restarts and applies live without touching settings; the /save proposal offers Decline / Save and writes the file",
    fixture: { scripts, settings: "[ask]\nsettingGuardMillis = 200\n" },
    async run(t) {
      const app = await ready(t);
      await send(app, "Switch theme for now");
      await t.step("a plain change offers only Decline and Until SyPi restarts", async () => {
        await app.waitFor("Until SyPi restarts", { timeoutMs: 30000 });
        expect(!(await app.text()).includes("Save to my settings"), "a plain change offers Save");
      });
      await t.step("Until SyPi restarts applies the theme and writes nothing", async () => {
        await choose(app, "Until SyPi restarts");
        await app.waitFor("Theme switched for now.", { timeoutMs: 30000 });
        if (app.size.cols >= 100) await app.waitFor("Synthryn Paper");
        expect(!/paper/u.test(toml(t)), `written:\n${toml(t)}`);
      });
      await send(app, "Keep a theme for good");
      await t.step(
        "the /save proposal offers Decline and Save, not Until SyPi restarts",
        async () => {
          await app.waitFor("Save to my settings", { timeoutMs: 30000 });
          expect(
            !(await app.text()).includes("Until SyPi restarts"),
            "a save offers 'until restart'",
          );
        },
      );
      await t.step("Save to my settings writes the file", async () => {
        await choose(app, "Save to my settings");
        await app.waitFor("Theme kept for good.", { timeoutMs: 30000 });
        expect(/midnight/u.test(toml(t)), `not saved:\n${toml(t)}`);
      });
    },
  },
  {
    id: "walk.steps-model-details",
    area: "walk",
    title: "5.1 /model shows each model's effort levels and context window beside its name",
    async run(t) {
      const fake = await startFakeAnthropic(t);
      try {
        const app = await ready(t, { env: fake.env });
        await signInAnthropic(app);
        await app.clickId("modal-close");
        await command(app, "/model");
        await app.waitFor("Claude Opus 4.6");
        await app.expectStable();
        const flat = (await textOf(app)).replace(/\s+/gu, " ");
        for (const [name, effort] of [
          ["Claude Sonnet 4.6", "low/medium/high ·"],
          ["Claude Opus 4.6", "low/medium/high/max ·"],
        ]) {
          const row = flat.slice(flat.indexOf(name), flat.indexOf(name) + 140);
          expect(row.includes(effort), `${name}: no effort levels:\n${row}`);
          expect(row.includes("200k context"), `${name}: no context window:\n${row}`);
        }
      } finally {
        fake.close();
      }
    },
  },
];
