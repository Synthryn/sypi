// The runtime behind the client, against the scripted fake model (no real provider is ever called).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";

const reply = "Fake model reply.";
const read = { tool: "read", args: { path: "notes.txt", range: null } };

async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  return app;
}

async function send(app, text) {
  await app.type(text);
  await app.waitFor(text);
  await app.expectStable(undefined, { ms: 200 });
  await app.press("Enter");
}

export default [
  {
    id: "runtime.turn",
    area: "runtime",
    title:
      "A turn streams a reply, completes with a receipt (model, time, tokens) and the status returns to idle",
    async run(t) {
      const app = await ready(t);
      await send(app, "hello runtime");
      await t.step("the user message and the reply are in the transcript", async () => {
        await app.waitFor("hello runtime");
        await app.waitFor(reply, { timeoutMs: 30000 });
      });
      await t.step("the receipt reports model and usage", async () => {
        // A narrow window drops the model name from the receipt (the header names it).
        const model = app.size.cols < 60 ? "" : "fake-model\\s+·\\s+";
        await app.waitFor(new RegExp(`${model}[\\d.]+s\\s+·\\s+1\\.3k tokens`, "u"));
      });
      await t.step("the status line is idle again", () => app.waitFor(/runtime[^\n]*idle/u));
    },
  },
  {
    id: "runtime.provider-error",
    area: "runtime",
    title: "A provider HTTP 500 shows its status class and the app recovers for the next message",
    fixture: { scripts: { "break the provider": { error: 500, message: "upstream exploded" } } },
    async run(t) {
      const app = await ready(t);
      await send(app, "please break the provider");
      await t.step("the failure names the status class and reason", async () => {
        await app.waitFor(/500/u, { timeoutMs: 30000 });
        await app.waitFor(/upstream exploded|server error|provider/iu);
      });
      await t.step("a Retry action is offered", () => app.waitFor(/Retry/u));
      await t.step("the next message works", async () => {
        await send(app, "all fine now");
        await app.waitFor(reply, { timeoutMs: 30000 });
      });
    },
  },
  {
    id: "runtime.long-turn",
    area: "runtime",
    title: "A never-ending turn can be stopped with Esc and the UI stays responsive meanwhile",
    fixture: { scripts: { "loop forever": { steps: [read], loop: true } } },
    async run(t) {
      writeFileSync(join(t.fixture.workspace, "notes.txt"), "alpha\nbeta\n");
      const app = await ready(t);
      await send(app, "please loop forever");
      await t.step("the turn is running and the UI still takes input", async () => {
        await app.waitFor(/Working|Stop|Allow|running/iu, { timeoutMs: 30000 });
        await app.type("typed while busy");
        await app.waitFor("typed while busy");
      });
      await t.step("Esc stops the turn", async () => {
        for (let i = 0; i < 8 && (await app.find(/Working|running/iu)).length > 0; i += 1) {
          await app.press("Esc");
          await app.expectStable(undefined, { ms: 400 });
        }
        await app.waitFor(/runtime[^\n]*idle/u, { timeoutMs: 15000 });
      });
      await t.step("a fresh message is answered afterwards", async () => {
        await app.press("Ctrl+U");
        await send(app, "after the stop");
        await app.waitFor(reply, { timeoutMs: 30000 });
      });
    },
  },
  {
    id: "runtime.tool-turn",
    area: "runtime",
    title: "A scripted read tool call asks for approval, runs once allowed and the result is shown",
    fixture: { scripts: { "read and wait": { steps: [read], final: "Finished reading." } } },
    async run(t) {
      writeFileSync(join(t.fixture.workspace, "notes.txt"), "alpha\nbeta\n");
      const app = await ready(t);
      await send(app, "please read and wait");
      await t.step("an approval card names the action", async () => {
        await app.waitFor(/Allow once/iu, { timeoutMs: 30000 });
        await app.waitFor(/notes\.txt/u);
      });
      await t.step("clicking Allow once runs the tool", async () => {
        await app.clickId("approval-once");
        await app.waitFor("Finished reading.", { timeoutMs: 30000 });
      });
      await t.step("the tool card shows what it read", () => app.waitFor(/notes\.txt/u));
    },
  },
  {
    id: "runtime.reattach",
    area: "runtime",
    title: "Quit and relaunch reaches the composer without any runtime error, twice in a row",
    timeoutMs: 180000,
    async run(t) {
      let first = await ready(t);
      await send(first, "survive restarts");
      await first.waitFor(reply, { timeoutMs: 30000 });
      for (const round of [1, 2]) {
        await t.step(`quit ${round}`, () => first.quit());
        first = t.launch();
        await t.step(`relaunch ${round} reaches the composer`, async () => {
          await first.waitFor("Message SyPi", { timeoutMs: 40000 });
          const text = await first.text();
          expect(
            !/private runtime credentials|Runtime did not start|could not/iu.test(text),
            `a runtime error is shown:\n${text}`,
          );
        });
      }
      await t.step("and it still answers", async () => {
        await send(first, "one more");
        await first.waitFor(reply, { timeoutMs: 30000 });
      });
    },
  },
];
