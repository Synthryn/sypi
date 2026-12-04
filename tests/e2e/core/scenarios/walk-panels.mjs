// WALKTHROUGH.md steps 20.1 and 20.2: plugin panels share one frame, scroll, take the focus ring, and close
// newest first with Esc or with the ✕ in their header, each at the wide and the phone-portrait size.
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";

const SIZES = [
  [150, 44],
  [45, 60],
];
const PANELS = [
  ["/goal", "Start one with /goal", "goal", "Goal"],
  ["/plan", "Plan mode is on", "plan", "Plan"],
  ["/delegate", "Configuration).", "subagents", "Subagents"],
];
const fixture = { plugins: ["goal", "plan", "subagents"], calm: true };
const closeId = (key) => `plugin-panel-close-${key}`;

/** Opens the three panels, each command once the previous panel is up. */
async function openAll(app) {
  for (const [slash, shown] of PANELS) {
    await command(app, slash);
    await app.waitFor(shown, { timeoutMs: 15000 });
    await app.expectStable(undefined, { ms: 400 });
  }
}

export default [
  {
    id: "walk.panels-chrome",
    area: "walk",
    title:
      "20.1 Goal, Plan and Subagents panels share one frame: a maker chip, a fold and a ✕ of one size in one column",
    timeoutMs: 120000,
    fixture,
    async run(t) {
      const app = await ready(t);
      await openAll(app);
      for (const [cols, rows] of SIZES) {
        await t.step(`${cols}x${rows}: the headers line up`, async () => {
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 600 });
          const text = await app.text();
          for (const [, , , maker] of PANELS) expect(text.includes(maker), `no ${maker} header`);
          const closes = [];
          for (const [, , key] of PANELS) closes.push(await app.boundsOf(closeId(key)));
          expect(
            new Set(closes.map((c) => `${c.width}x${c.height}`)).size === 1,
            `✕ sizes differ: ${JSON.stringify(closes)}`,
          );
          expect(
            new Set(closes.map((c) => c.col)).size === 1,
            `✕ columns differ: ${JSON.stringify(closes)}`,
          );
          const toggles = [];
          for (const [, , key] of PANELS)
            toggles.push(await app.boundsOf(`plugin-panel-toggle-${key}`));
          expect(
            new Set(toggles.map((b) => b.col)).size === 1,
            `headers start in different columns: ${JSON.stringify(toggles)}`,
          );
          expect(
            closes.every((c) => c.col + c.width <= cols),
            `a ✕ is off screen: ${JSON.stringify(closes)}`,
          );
        });
      }
    },
  },
  {
    id: "walk.panels-close",
    area: "walk",
    title:
      "20.2 Esc closes the newest panel first, the ✕ in a header closes that panel with the mouse, and a short window scrolls the stack",
    timeoutMs: 150000,
    fixture,
    async run(t) {
      for (const [cols, rows] of SIZES) {
        // A closed panel stays closed in a session: each size starts its own.
        const app = await ready(t, { cols, rows });
        await openAll(app);
        await t.step(`${cols}x${rows}: a short window scrolls the stack`, async () => {
          await app.resize(cols, cols < 80 ? 22 : 16);
          await app.expectStable(undefined, { ms: 600 });
          expect(
            !(await app.text()).includes("Configuration)."),
            "the whole stack fits the short window",
          );
          await app.scroll("No goal in this session yet.", "down", 40);
          await app.waitFor("Configuration).", { timeoutMs: 8000 });
          // Each queued wheel notch lands in its own frame: under load the text shows before the last one.
          await app.expectStable(undefined, { ms: 600, timeoutMs: 30000 });
          // Its last row turns into "More below" on the first notch up; the wheel still reaches the stack there.
          await app.scroll("Configuration).", "up", 40);
          await app.waitFor("No goal in this session yet.", { timeoutMs: 30000 });
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 600 });
        });
        await t.step(`${cols}x${rows}: Shift+Tab from the composer reaches Cancel`, async () => {
          // The panels sit above the composer: backwards from it is the way in.
          const seen = [];
          for (let i = 0; i < 8 && seen.at(-1) !== "button-cancel"; i += 1) {
            await app.press("Shift+Tab");
            await app.expectStable(undefined, { ms: 300 });
            seen.push(app.inspectFrame()?.focused);
          }
          expect(seen.at(-1) === "button-cancel", `Cancel was not reached: ${seen.join(" > ")}`);
          expect((await app.stateOf("button-cancel")).focused, "Cancel is not focused");
          await app.clickId("composer-input");
        });
        await t.step(`${cols}x${rows}: Tab from the composer reaches a panel control`, async () => {
          // Forward walks the same ring as Shift+Tab: after the status line it wraps to the panels' Cancel.
          // The ring is read off the screen: the inspect frame's `focused` is one move behind on this wrap.
          await app.clickId("composer-input");
          let reached = false;
          for (let i = 0; i < 14 && !reached; i += 1) {
            await app.press("Tab");
            await app.expectStable(undefined, { ms: 300 });
            reached = /│ Cancel │/u.test(await app.text());
          }
          expect(reached, "Tab never put the focus ring on the panel's Cancel");
          await app.clickId("composer-input");
        });
        await t.step(`${cols}x${rows}: ✕ closes only its own panel`, async () => {
          await app.clickId(closeId("plan"));
          await app.waitGone("Plan mode is on");
          const text = await app.text();
          expect(text.includes("Start one with /goal"), "the Goal panel went with it");
          expect(text.includes("Configuration)."), "the Subagents panel went with it");
          await app.waitIdGone(closeId("plan"));
        });
        await t.step(`${cols}x${rows}: Esc closes the newest, then the next`, async () => {
          await app.clickId("composer-input");
          await app.press("Esc");
          await app.waitGone("Configuration).");
          expect((await app.text()).includes("Start one with /goal"), "Esc closed the older one");
          await app.press("Esc");
          await app.waitGone("Start one with /goal");
        });
        await app.quit();
      }
    },
  },
];
