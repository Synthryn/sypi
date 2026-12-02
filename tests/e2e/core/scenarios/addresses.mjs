import { expect } from "../lib/expect.mjs";
import { ready, send } from "./kit.js";

const readDiff = { tool: "read", args: { path: "@git/diff", range: null } };
const replyStep = (content) => ({
  tool: "write",
  args: { path: "@reply", mode: "create", expectedRevision: "target-absent", content },
});

export default [
  {
    id: "addresses.refused-card",
    area: "addresses",
    title:
      "A refused @git read names the address and says why on its card, and the reply link says so too",
    fixture: { scripts: { "show diff": { steps: [readDiff], final: "Here it is: @git/diff" } } },
    async run(t) {
      const app = await ready(t);
      await send(app, "show diff");
      await app.waitFor("Here it is", { timeoutMs: 30000 });
      await t.step("the card is named after the read, not a bare 'tool'", async () => {
        await app.waitFor("read @git/diff");
        expect((await app.find(/▸ tool/u)).length === 0, "an anonymous 'tool' card is shown");
      });
      await t.step("the card itself says why it was refused", async () => {
        await app.waitFor("needs a read grant");
      });
      await t.step(
        "the link in the reply opens the viewer with the same reason; Esc closes",
        async () => {
          await app.expectStable(undefined, { ms: 600 });
          const [reply] = await app.find("Here it is");
          await app.tap({ text: "@git/diff", row: reply.row });
          await app.waitFor("Can’t show this");
          await app.press("Esc");
          await app.waitGone("Can’t show this");
        },
      );
    },
  },
  {
    id: "addresses.reply-update",
    area: "addresses",
    title: "@reply posts an Update block mid-turn and is not counted as a changed file",
    fixture: {
      scripts: {
        "send update": { steps: [replyStep("Halfway, **still working**.")], final: "Finished." },
      },
    },
    async run(t) {
      const app = await ready(t);
      await send(app, "send update");
      await app.waitFor("Finished.", { timeoutMs: 30000 });
      await app.waitFor("Update");
      await app.waitFor("still working");
      await app.expectStable(undefined, { ms: 600 });
      expect((await app.find(/\d+ files? \+\d/u)).length === 0, "@reply shows as a changed file");
      expect((await app.find("Changes")).length === 0, "a changes summary appeared for @reply");
    },
  },
];
