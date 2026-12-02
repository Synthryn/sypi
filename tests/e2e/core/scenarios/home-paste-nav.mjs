// Calm home that fits, ask-before-paste, and Alt+H from full-screen pages.
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";

const bottom = (b) => b.row + b.height;
const big = (label) => Array.from({ length: 30 }, (_, i) => `${label} row ${i}`).join("\n");

export default [
  ...[
    ["home.fits-wide", 150, 44],
    ["home.fits-narrow", 45, 60],
  ].map(([id, cols, rows]) => ({
    id,
    area: "home",
    title: `The home fits at ${cols}x${rows}: composer and info line in view, nothing clipped`,
    async run(t) {
      // Ids, not text: this also runs on the native route, where the cells hold no words.
      const app = t.launch();
      await app.waitId("composer-input", { timeoutMs: 30000 });
      await app.resize(cols, rows);
      await app.expectStable(undefined, { ms: 600 });
      await t.step("composer and the home info line are inside the window", async () => {
        const info = await app.waitId("home-info");
        const frame = app.inspectFrame();
        const send = await app.boundsOf("composer-input");
        expect(bottom(send) <= frame.rows, "the composer input runs past the window");
        // A wide window leaves the folder to the status line, so with nothing else to say the line draws nothing.
        if (info.bounds === null) return;
        expect(bottom(info.bounds) <= frame.rows, "the info line runs past the window");
        expect(
          info.bounds.col + info.bounds.width <= frame.cols,
          "the info line is cut at the side",
        );
      });
    },
  })),
  {
    id: "composer.paste-ask",
    area: "composer",
    title:
      "A large paste asks first (nothing inserted yet); Esc keeps one chip, shown once, sent in full",
    async run(t) {
      const app = await ready(t);
      await app.paste(big("ask"));
      await t.step("the options appear before anything is inserted", async () => {
        await app.waitId("composer-paste-menu");
        const text = await app.text();
        expect(!text.includes("ask row 0"), "the pasted text is already in the input");
        expect(!text.includes("Pasted 30 lines"), "a chip is already there before the answer");
      });
      await t.step("Esc keeps the chip: one chip, no second copy in the input line", async () => {
        await app.press("Esc");
        await app.waitIdGone("composer-paste-menu");
        await app.waitFor("Pasted 30 lines");
        const text = await app.text();
        expect(text.split("Pasted 30 lines").length === 2, "the chip's words show more than once");
        expect(!text.includes("[pasted"), "the old [pasted N lines] text is back in the input");
      });
      await t.step("sending delivers the paste in full", async () => {
        await app.press("Enter");
        await app.waitFor(() => t.fixture.model.log().includes("ask row 0\\nask row 1\\n"), {
          timeoutMs: 30000,
        });
      });
    },
  },
  {
    id: "composer.paste-pick",
    area: "composer",
    title: "Arrow keys and Enter pick a form (Quoted block); the choice is inserted once",
    async run(t) {
      const app = await ready(t);
      await app.paste(big("pick"));
      await app.waitId("composer-paste-menu");
      await app.press("Down");
      await app.press("Down");
      await app.press("Enter");
      await app.waitIdGone("composer-paste-menu");
      await app.press("Enter");
      await app.waitFor(
        () => /<pasted-text lines=\\?"30\\?">\\npick row 0/u.test(t.fixture.model.log()),
        { timeoutMs: 30000 },
      );
    },
  },
  {
    id: "nav.home-from-pages",
    area: "nav",
    title: "Alt+H leaves Library and Instructions for the home",
    async run(t) {
      const app = await ready(t);
      for (const [slash, marker] of [
        ["/resume", "Search sessions"],
        ["/instructions", "Next-request instructions"],
      ]) {
        await t.step(`${slash} then Alt+H`, async () => {
          await command(app, slash);
          await app.waitFor(marker, { timeoutMs: 15000 });
          await app.press("Alt+H");
          await app.waitGone(marker, { timeoutMs: 8000 });
          await app.waitFor("Message SyPi");
          await app.waitFor(t.fixture.workspace);
        });
      }
    },
  },
];
