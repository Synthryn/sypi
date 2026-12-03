// /goal with the goal package installed: the kick-off reaches the model, and a bare /goal says how to start.
import { expect } from "../lib/expect.mjs";
import { command, modelRequests, ready, send, text } from "./kit.js";

const KICKOFF = "Work on the goal now.";

export default [
  {
    id: "goal.kickoff",
    area: "goal",
    title:
      "/goal <objective> starts the goal and sends the kick-off message to the model, and the next message is sent, not left in the composer",
    fixture: {
      plugins: ["goal"],
      scripts: { [KICKOFF]: text("Kickoff answered."), "second message": text("Second answered.") },
    },
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await command(app, "/goal Make the build green");
      await t.step("the request to keep working is put to the person; Allow", async () => {
        await app.waitFor("Permission", { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 1500 }); // presses are ignored for the card's first second
        await app.click({ text: "Allow", last: true });
      });
      await t.step("the kick-off message reaches the model and is answered", async () => {
        await app.waitFor("Kickoff answered.", { timeoutMs: 30000 });
        expect(t.fixture.model.log().includes(KICKOFF), "the model never saw the kick-off");
      });
      await t.step("a later message is sent and the composer empties", async () => {
        const before = modelRequests(t);
        await send(app, "second message");
        await app.waitFor("Second answered.", { timeoutMs: 30000 });
        expect(modelRequests(t) > before, "the second message never reached the model");
        await app.waitGone("Message SyPi second message");
      });
    },
  },
  {
    id: "goal.bare-command",
    area: "goal",
    title:
      "A bare /goal with no goal says how to start one, whether or not a goal panel was open before",
    fixture: { plugins: ["goal"] },
    async run(t) {
      const app = await ready(t);
      for (const round of ["first", "second"])
        await t.step(`${round} bare /goal explains /goal <objective>`, async () => {
          await command(app, "/goal");
          await app.waitFor(/\/goal <objective>/u, { timeoutMs: 15000 });
          expect(
            (await app.find(/Request failed|can't continue/u)).length === 0,
            "bare /goal reported a failure",
          );
          await app.press("Esc");
        });
      await t.step("nothing was sent to the model", () =>
        expect(modelRequests(t) === 0, "bare /goal sent a message to the model"),
      );
    },
  },
];
