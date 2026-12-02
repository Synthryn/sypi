import { expect, inkOf } from "../lib/expect.mjs";

const SIZES = [
  [250, 70],
  [45, 60],
  [150, 44],
];

export default [
  {
    id: "resize.cycle",
    area: "resize",
    title: "150x44 -> 250x70 -> 45x60 -> 150x44 keeps text visible and input responsive",
    async run(t) {
      const app = t.launch({ cols: 150, rows: 44 });
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.type("seed");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      for (const [cols, rows] of SIZES) {
        await t.step(`resize to ${cols}x${rows}`, async () => {
          await app.resize(cols, rows);
          await app.waitFor("Fake model reply.", { timeoutMs: 20000 });
          const screen = await app.screen();
          expect(screen.cols === cols && screen.rows === rows, "driver size mismatch");
          expect(inkOf(screen) > 60, "screen is nearly blank after the resize");
        });
        await t.step(`input responds at ${cols}x${rows}`, async () => {
          const word = `w${cols}x${rows}`;
          await app.type(word);
          await app.waitFor(word, { timeoutMs: 10000 });
          for (let i = 0; i < word.length; i += 1) await app.press("Backspace");
          await app.waitGone(word, { timeoutMs: 10000 });
        });
      }
      await t.step("no modal opened by itself", async () => {
        await app.expectStable(undefined, { ms: 500 });
        expect(
          !/Settings|Choose|Permissions/u.test(
            (await app.text()).split("\n").slice(0, 3).join("\n"),
          ),
          "a modal is open",
        );
      });
    },
  },
];
