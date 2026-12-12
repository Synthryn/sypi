// Session library: automatic titles and the preview of the selected session.
import { expect } from "../lib/expect.mjs";
import { REPLY, command, ready, sendAndWait } from "./kit.js";

const FIRST = "plan the release";

export default [
  {
    id: "sessions.auto-title",
    area: "sessions",
    title:
      "With local titles a session is titled from its first message, a rename wins over it, and both survive a restart",
    fixture: { settings: '[library]\ntitles = "local"\n' },
    async run(t) {
      const first = await ready(t);
      await sendAndWait(first, `${FIRST}   and ship it`);
      await t.step("the library names the session after its first message", async () => {
        await command(first, "/resume");
        await first.waitFor(/○\s+plan the release/u, { timeoutMs: 15000 });
        expect(!/Untitled session/u.test(await first.text()), "the session is untitled");
      });
      await t.step("Ctrl+R renames it and the new name replaces the derived one", async () => {
        await first.press("Ctrl+R");
        await first.waitFor("Rename");
        await first.expectStable(undefined, { ms: 300 });
        for (let i = 0; i < 60; i += 1) await first.press("Backspace");
        await first.type("Ship plan");
        await first.waitFor("Ship plan");
        await first.press("Enter");
        await first.waitFor(/○\s+Ship plan/u, { timeoutMs: 15000 });
      });
      await t.step("quit and relaunch: the rename is still the name", async () => {
        await first.press("Esc");
        await first.quit();
        const second = await ready(t);
        await command(second, "/resume");
        await second.waitFor(/○\s+Ship plan/u, { timeoutMs: 20000 });
        expect(!/Untitled session/u.test(await second.text()), "the session is untitled");
      });
    },
  },
  {
    id: "sessions.model-title",
    area: "sessions",
    title: "By default the session's own model titles it after the first reply and a rename wins",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, FIRST);
      await t.step("the library shows the model's title, not the first message", async () => {
        await app.waitFor(/Fake model reply/u);
        await command(app, "/resume");
        await app.waitFor(/○\s+Fake model reply/u, { timeoutMs: 20000 });
      });
      await t.step("Ctrl+R renames it and the new name stays", async () => {
        await app.press("Ctrl+R");
        await app.waitFor("Rename");
        await app.expectStable(undefined, { ms: 300 });
        for (let i = 0; i < 40; i += 1) await app.press("Backspace");
        await app.type("Mine");
        await app.press("Enter");
        await app.waitFor(/○\s+Mine/u, { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "sessions.auto-title-restart",
    area: "sessions",
    title: "An automatic title is stored with the session and is the same after a restart",
    fixture: { settings: '[library]\ntitles = "local"\n' },
    async run(t) {
      const first = await ready(t);
      await sendAndWait(first, FIRST);
      await command(first, "/resume");
      // FIRST is in the transcript already; the library's search field says it opened. Until the
      // command clears the draft, Esc and Ctrl+C belong to the composer ("/resume" is cleared, not quit).
      await first.waitFor("Search sessions", { timeoutMs: 15000 });
      await first.waitFor(/○\s+plan the release/u, { timeoutMs: 15000 });
      await first.press("Esc");
      await first.waitGone("Search sessions", { timeoutMs: 5000 });
      await first.quit();
      const second = await ready(t);
      await command(second, "/resume");
      await second.waitFor(FIRST, { timeoutMs: 20000 });
      expect(!/Untitled session/u.test(await second.text()), "the session is untitled");
    },
  },
  {
    id: "sessions.preview-side",
    area: "sessions",
    title: "At 150x44 /resume shows the selected session's last messages beside the list",
    async run(t) {
      const app = await ready(t, { cols: 150, rows: 44 });
      await sendAndWait(app, FIRST);
      await command(app, "/resume");
      await t.step(
        "the preview holds the conversation while the transcript is replaced",
        async () => {
          await app.waitId("library-preview", { timeoutMs: 15000 });
          await app.waitFor(REPLY, { timeoutMs: 15000 });
        },
      );
      await t.step("it sits right of the list", async () => {
        const preview = await app.waitId("library-preview");
        const row = await app.waitId("library-row-0");
        expect(preview.bounds.col >= row.bounds.col + row.bounds.width / 2, "not beside the list");
      });
      await t.step("Alt+P hides it and the button brings it back", async () => {
        await app.press("Alt+p");
        await app.waitIdGone("library-preview", { timeoutMs: 5000 });
        await app.clickId("library-preview-toggle");
        await app.waitId("library-preview", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "sessions.preview-narrow",
    area: "sessions",
    title: "At 45x60 the preview is off until Alt+P or its button shows it below the list",
    async run(t) {
      const app = await ready(t, { cols: 45, rows: 60 });
      await sendAndWait(app, FIRST);
      await command(app, "/resume");
      await app.waitId("library-row-0", { timeoutMs: 15000 });
      await t.step("the key hints stay on the footer line", () =>
        app.waitFor(/Enter open/u, { timeoutMs: 5000 }),
      );
      await t.step("hidden at first", async () => {
        expect((await app.find("library-preview")).length === 0, "preview shown");
        await app.waitIdGone("library-preview", { timeoutMs: 2000 });
      });
      await t.step("Alt+P shows it below the list, inside the screen", async () => {
        await app.press("Alt+p");
        const preview = await app.waitId("library-preview", { timeoutMs: 5000 });
        await app.waitFor(REPLY, { timeoutMs: 15000 });
        const row = await app.waitId("library-row-0");
        expect(preview.bounds.row > row.bounds.row, "preview is not below the list");
        expect(preview.bounds.col + preview.bounds.width <= 45, "preview is clipped");
      });
      await t.step("the button hides it again", async () => {
        await app.clickId("library-preview-toggle");
        await app.waitIdGone("library-preview", { timeoutMs: 5000 });
      });
    },
  },
];
