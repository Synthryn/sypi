import { expect } from "../lib/expect.mjs";

const reply = "Fake model reply.";

export default [
  {
    id: "sessions.new-command",
    area: "sessions",
    title: "/new + Enter opens a new session and the composer still works",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.type("before new");
      await app.press("Enter");
      await app.waitFor(reply, { timeoutMs: 30000 });
      await t.step("type /new and Enter", async () => {
        await app.type("/new");
        await app.waitFor("/new");
        await app.press("Enter");
      });
      await t.step("old conversation is gone, no error", async () => {
        await app.waitGone("before new", { timeoutMs: 20000 });
        const text = await app.text();
        expect(!/could not|failed|superseded/iu.test(text), `an error is shown:\n${text}`);
      });
      await t.step("new session accepts and answers a message", async () => {
        await app.type("after new");
        await app.press("Enter");
        await app.waitFor("after new");
        await app.waitFor(reply, { timeoutMs: 30000 });
      });
    },
  },
  {
    id: "sessions.restart-reattach",
    area: "sessions",
    title: "Quit and relaunch on the same state shows the earlier conversation",
    async run(t) {
      const first = t.launch();
      await first.waitFor("Message SyPi", { timeoutMs: 30000 });
      await first.type("remember this");
      await first.press("Enter");
      await first.waitFor(reply, { timeoutMs: 30000 });
      await t.step("quit cleanly", () => first.quit());
      const second = t.launch();
      await t.step("relaunch reaches the composer", () =>
        second.waitFor("Message SyPi", { timeoutMs: 40000 }),
      );
      await t.step("earlier text is visible", async () => {
        await second.waitFor("remember this", { timeoutMs: 20000 });
        await second.waitFor(reply, { timeoutMs: 20000 });
      });
      await t.step("composer is responsive", async () => {
        await second.type("still alive");
        await second.waitFor("still alive");
      });
    },
  },
];
