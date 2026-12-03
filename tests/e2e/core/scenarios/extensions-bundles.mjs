// The Bundles tab of the Extensions page: choose a bundle, review it, go back, and the app is still there.
import { command, ready } from "./kit.js";
import { expect } from "../lib/expect.mjs";

const SIZES = [
  [150, 44],
  [45, 60],
];
const REVIEW = /Review \d+ plugins/u;
const INTRO = "Tap the kinds of work you do.";

export default [
  {
    id: "extensions.bundles-review",
    area: "extensions",
    title:
      "Bundles: choosing a bundle, Review and Back return to the bundle list, Review stays in view, at 150x44 and 45x60",
    timeoutMs: 110000,
    fixture: { plugins: ["goal", "git", "memory"], calm: true },
    async run(t) {
      const app = await ready(t, { cols: 150, rows: 44 });
      await command(app, "/extensions");
      await app.waitFor("Extension folder path", { timeoutMs: 20000 });
      for (const [cols, rows] of SIZES) {
        await t.step(`${String(cols)}x${String(rows)}`, async () => {
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 600 });
          await app.clickId("extensions-tab-bundles");
          await app.waitIdPrefix("bundle-card-coding");
          await app.clickId("bundle-card-coding");
          await app.waitFor(REVIEW);
          // Page the sheet to the bottom: the primary action is a footer, not the last row.
          for (let i = 0; i < 6; i += 1) {
            await app.press("PageDown");
            await app.expectStable(undefined, { ms: 150 });
          }
          expect((await app.find(REVIEW)).length > 0, `Review is out of view at ${cols}x${rows}`);
          await app.clickId("bundles-review");
          await app.waitFor("Install", { timeoutMs: 30000 });
          await app.expectStable(undefined, { ms: 600 });
          await app.clickId("bundles-review-back");
          await app.waitIdGone("bundles-review-back");
          // Back keeps the scroll offset: page up until the intro is in view again.
          for (let i = 0; i < 12 && (await app.find(INTRO)).length === 0; i += 1) {
            await app.press("PageUp");
            await app.expectStable(undefined, { ms: 150 });
          }
          await app.waitFor(INTRO, { timeoutMs: 10000 });
          await app.waitIdPrefix("bundle-card-coding");
          await app.waitFor(REVIEW);
          await app.expectStable(undefined, { ms: 400 });
          if (rows !== 60) await app.clickId("bundle-card-coding"); // unchoose for the next size
          await app.expectStable(undefined, { ms: 300 });
        });
      }
    },
  },
];
