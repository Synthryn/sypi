import { expect, inkOf } from "../lib/expect.mjs";

export default [
  {
    id: "launch.composer",
    area: "launch",
    title: "Launches to the composer with a visible status line and mouse reporting on",
    async run(t) {
      const app = t.launch();
      await t.step("composer is on screen", () =>
        app.waitFor("Message SyPi", { timeoutMs: 30000 }),
      );
      await t.step("send button and hints are visible", async () => {
        await app.waitFor("Send");
        await app.waitFor(/Enter to send/u);
      });
      await t.step("status line shows the runtime is up", () => app.waitFor(/runtime/u));
      await t.step("app asked for SGR mouse reporting", async () => {
        const { mouse, cursor } = await app.screen();
        expect(mouse.includes("1006"), `SGR mouse (1006) not enabled: ${mouse}`);
        expect(
          mouse.includes("1003") || mouse.includes("1002"),
          `motion reporting not enabled: ${mouse}`,
        );
        expect(cursor.hidden === false, "no visible text cursor in the composer");
      });
      await t.step("screen has real content", async () => {
        expect(inkOf(await app.screen()) > 80, "screen is nearly blank");
      });
    },
  },
  {
    id: "launch.click-dismiss",
    area: "launch",
    title: "A mouse click on a button works (dismisses the packages notice)",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await t.step("notice with a Dismiss button is up", () =>
        app.waitFor("Dismiss", { timeoutMs: 15000 }),
      );
      await t.step("click Dismiss", () => app.click("Dismiss"));
      await t.step("notice is gone", () => app.waitGone("Dismiss", { timeoutMs: 10000 }));
    },
  },
  {
    id: "launch.quit-ctrl-c",
    area: "launch",
    title:
      "Ctrl+C quits promptly and exits cleanly and leaves no stray process (only the detached runtime may stay)",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      const result = await t.step("Ctrl+C exits and leaves no orphans", () => app.quit());
      expect(result.ms < 12000, `quit took ${result.ms} ms`);
      if (result.runtimeLingers)
        t.note("the detached runtime outlived the client (by design: a relaunch reattaches)");
    },
  },
];
