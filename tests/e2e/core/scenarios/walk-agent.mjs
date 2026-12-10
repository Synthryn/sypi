// WALKTHROUGH.md parts 2 and 3: a first real conversation in a workspace, and the command approval setting.
import { expect } from "../lib/expect.mjs";
import { echoStep, ready, workspaceFile } from "./kit.js";
import { sleep } from "../lib/session.mjs";
import { textOf } from "./signin.mjs";

const PROMPT = "Read add.mjs, run the tests, then explain what this project does";
const CODE = "export const add = (a, b) => a + b;";
const FINAL = `add.mjs exports one function.\n\n\`\`\`js\n${CODE}\n\`\`\`\n\nThe tests passed.`;

export default [
  {
    id: "walk.first-conversation",
    area: "walk",
    title:
      "6.1-6.5 Read add.mjs, run the tests, explain: two finished tool cards, a formatted reply, copy by mouse and by /copy",
    fixture: {
      scripts: {
        [PROMPT]: {
          steps: [{ tool: "read", args: { path: "add.mjs", range: null } }, echoStep],
          final: FINAL,
        },
      },
    },
    timeoutMs: 120000,
    async run(t) {
      workspaceFile(t, "add.mjs", `${CODE}\n`);
      const app = await ready(t);
      await app.type(PROMPT);
      await app.waitFor("Read add.mjs");
      await app.expectStable(undefined, { ms: 300 });
      await app.press("Enter");
      await t.step("the read and the command each ask once, then the turn finishes", async () => {
        await app.waitFor(/Allow once/u, { timeoutMs: 30000 });
        await app.press("Alt+o");
        await app.waitFor(/Run echo/u, { timeoutMs: 30000 }); // the read is done, the command's card follows
        await app.waitFor(/Allow once/u, { timeoutMs: 30000 });
        await sleep(500); // the spinner never lets the screen settle
        await app.press("Alt+o");
        await app.waitFor("The tests passed.", { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 500 });
      });
      await t.step("both tool cards are finished and the code is in a block", async () => {
        await app.waitFor(/read\s+add\.mjs/u);
        await app.waitFor(/bash \S*\/bin\/echo/u);
        expect((await app.find("✓")).length >= 2, "a tool card is not marked finished");
        await app.waitId("code-block-1");
        const screen = await textOf(app);
        expect(
          /\d{1,2}:\d\d [AP]M/u.test(screen) && screen.includes("fake-model"),
          "the reply has no time and model",
        );
      });
      await t.step("the code block's copy control copies exactly the code", async () => {
        await app.hoverId("code-block-1");
        await app.clickId("code-code.copy-1");
        await app.waitFor(async () => (await app.clipboard()).some((c) => c.trim() === CODE));
      });
      await t.step("/copy copies the whole reply", async () => {
        await app.clickId("composer-input");
        await app.type("/copy");
        await app.waitFor("/copy");
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Enter");
        await app.waitFor(/Copied/iu);
        await app.waitFor(async () =>
          (await app.clipboard()).some((c) => c.includes("add.mjs exports one function")),
        );
        await app.expectStable(undefined, { ms: 800 });
        const screen = await textOf(app);
        expect(screen.includes("The tests passed."), "the reply vanished");
        expect(
          !screen.includes("Copy last reply"),
          "the command menu is still open after /copy ran",
        );
      });
    },
  },
];
