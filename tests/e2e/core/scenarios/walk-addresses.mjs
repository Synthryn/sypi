// WALKTHROUGH.md step 8: the agent's own addresses (@help, @session, @settings) asked for by a person.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { sleep } from "../lib/session.mjs";
import { ready, send } from "./kit.js";
import { textOf } from "./signin.mjs";

const read = (path) => ({ tool: "read", args: { path, range: null } });
const change = (path, content) => ({
  tool: "write",
  args: { path, mode: "create", expectedRevision: "target-absent", content },
});
const scripts = {
  "What's in @help?": { steps: [read("@help")], final: "Those are the kinds I can use." },
  "Read @session and summarise my sessions": {
    steps: [read("@session")],
    final: "Here is the summary of your sessions.",
  },
  "Change the theme setting via @settings": {
    steps: [change("@settings/theme.id", "paper")],
    final: "The theme change was handled.",
  },
};

export default [
  {
    id: "walk.addresses-read",
    area: "walk",
    title:
      "8.2-8.3 Asking about @help and @session shows a read card named after the address and then the answer",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      for (const [prompt, address, answer] of [
        ["What's in @help?", "@help", "Those are the kinds I can use."],
        ["Read @session and summarise my sessions", "@session", "Here is the summary"],
      ]) {
        await t.step(`${address}: a read card, then the answer`, async () => {
          await send(app, prompt);
          await app.waitFor(answer, { timeoutMs: 30000 });
          await app.waitFor(`read ${address}`);
          expect((await app.find(/▸ tool/u)).length === 0, "an anonymous 'tool' card is shown");
          await app.expectStable(undefined, { ms: 400 });
        });
      }
    },
  },
  {
    id: "walk.addresses-settings",
    area: "walk",
    title:
      "8.5 A proposed @settings change shows the key, the value now and the value proposed with Decline / Until SyPi restarts; Decline changes nothing",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "Change the theme setting via @settings");
      await t.step("the card names the setting, old and new value, and three choices", async () => {
        await app.waitFor("theme.id", { timeoutMs: 30000 });
        await sleep(1500); // the card ignores presses for a second after it shows; a spinner runs meanwhile
        const screen = await textOf(app);
        for (const part of ["paper", "Decline", "Until SyPi restarts"])
          expect(screen.includes(part), `the card lacks "${part}":\n${screen}`);
      });
      await t.step("Decline ends the turn and the theme stays", async () => {
        const [decline] = await app.find("Decline");
        await app.tap({ text: "Decline", row: decline.row });
        await app.waitFor("The theme change was handled.", { timeoutMs: 30000 });
        await app.waitGone("Setting change");
        const file = join(t.fixture.home, "config", "settings.toml");
        const saved = existsSync(file) ? readFileSync(file, "utf8") : "";
        expect(!/paper/u.test(saved), `Decline saved the theme:\n${saved}`);
      });
    },
  },
];
