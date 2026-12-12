import { expect, expectInside, inkOf } from "../lib/expect.mjs";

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
          // The old frame's text lingers in the screen model until the client repaints: wait for the
          // product's frame at the new size and for its composer painted where that frame put it.
          const screen = await app.waitFor(
            (s) => {
              const frame = app.inspectFrame();
              const input = frame?.nodes.find((node) => node.testId === "composer-input");
              return !s.live &&
                frame?.cols === cols &&
                frame.rows === rows &&
                input !== undefined &&
                s.text[input.bounds.row]?.includes("Message SyPi") &&
                s.text.some((row) => row.includes("Fake model reply."))
                ? s
                : undefined;
            },
            { timeoutMs: 20000 },
          );
          // That same settled screen: a later read can land inside the next frame's sync block, rows cleared and not yet redrawn.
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
  {
    id: "resize.phone-width",
    area: "resize",
    title: "At 45x60 and 40x60 the composer, a reply, the palette and Settings all fit",
    async run(t) {
      for (const cols of [45, 40]) {
        const app = t.launch({ cols, rows: 60 });
        await app.waitFor("Message SyPi", { timeoutMs: 30000 });
        await t.step(`${cols} cols: composer, Send and status line fit`, async () => {
          for (const target of ["Message SyPi", { text: "Send", last: true }, /runtime/u])
            expectInside(await app.locate(target), { cols, rows: 60 }, "main screen");
        });
        await t.step(`${cols} cols: a reply fits`, async () => {
          await app.type("phone");
          await app.waitFor("phone");
          await app.press("Enter");
          await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
          expectInside(await app.locate("Fake model reply."), { cols, rows: 60 }, "reply");
        });
        await t.step(`${cols} cols: the palette fits`, async () => {
          await app.type("\x0b");
          await app.waitFor("Command palette");
          expectInside(await app.locate("Command palette"), { cols, rows: 60 }, "palette title");
          expectInside(await app.locate("Type a command"), { cols, rows: 60 }, "palette search");
          await app.press("Esc");
          await app.waitGone("Command palette");
        });
        await t.step(`${cols} cols: Settings fits`, async () => {
          await app.type("/settings");
          await app.waitFor("/settings");
          await app.expectStable(undefined, { ms: 300 });
          await app.press("Enter");
          await app.waitFor(/Search settings|Appearance/u);
          const screen = await app.screen();
          expect(
            screen.text.every((line) => line.length <= cols),
            "a row is wider than the screen",
          );
          await app.press("Esc");
          await app.waitFor("Message SyPi");
        });
        await app.quit();
      }
    },
  },
  {
    id: "resize.small",
    area: "resize",
    title: "At 80x24 and 60x40 the composer, reply and status line fit and typing works",
    async run(t) {
      for (const [cols, rows] of [
        [80, 24],
        [60, 40],
      ]) {
        const app = t.launch({ cols, rows });
        await app.waitFor("Message SyPi", { timeoutMs: 30000 });
        await t.step(`${cols}x${rows}: send and see the reply`, async () => {
          await app.type("small screen");
          await app.waitFor("small screen");
          await app.press("Enter");
          await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
          for (const target of ["Message SyPi", { text: "Send", last: true }, /runtime/u])
            expectInside(await app.locate(target), { cols, rows }, "main screen");
        });
        await app.quit();
      }
    },
  },
  {
    id: "resize.modal-on-resize",
    area: "resize",
    title: "An open palette survives 150x44 -> 45x60 -> 150x44; no modal opens by itself otherwise",
    async run(t) {
      const app = t.launch({ cols: 150, rows: 44 });
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.type("\x0b");
      await app.waitFor("Command palette");
      for (const [cols, rows] of [
        [45, 60],
        [150, 44],
      ])
        await t.step(`resize to ${cols}x${rows}`, async () => {
          await app.resize(cols, rows);
          await app.waitFor("Command palette", { timeoutMs: 20000 });
          await app.waitFor("Type a command");
          expectInside(await app.locate("Command palette"), { cols, rows }, "palette title");
        });
      await t.step("Esc closes it; a resize after that opens nothing", async () => {
        await app.press("Esc");
        await app.waitGone("Command palette");
        await app.resize(45, 60);
        await app.resize(150, 44);
        await app.expectStable(undefined, { ms: 800 });
        const head = (await app.text()).split("\n").slice(0, 4).join("\n");
        expect(
          !/Settings|Choose|Permissions|Command palette|Notifications/u.test(head),
          `a modal opened:\n${head}`,
        );
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "resize.rapid",
    area: "resize",
    title: "A storm of 40 resizes leaves readable text, a working composer and a prompt exit",
    async run(t) {
      const app = t.launch({ cols: 150, rows: 44 });
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.type("storm");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      const sizes = [
        [250, 70],
        [45, 60],
        [100, 30],
        [60, 40],
        [180, 50],
        [80, 24],
        [45, 60],
        [150, 44],
      ];
      await t.step("40 resizes without waiting", async () => {
        for (let i = 0; i < 40; i += 1) {
          const [cols, rows] = sizes[i % sizes.length];
          await app.resize(cols, rows);
        }
        await app.resize(150, 44);
      });
      await t.step("text comes back", async () => {
        await app.waitFor("Fake model reply.", { timeoutMs: 20000 });
        await app.waitFor("Message SyPi", { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 400 }); // the last relayout may still be painting
        expect(inkOf(await app.screen()) > 60, "screen is nearly blank after the storm");
      });
      await t.step("typing works", async () => {
        await app.type("still here");
        await app.waitFor("still here", { timeoutMs: 10000 });
      });
      await t.step("Ctrl+C exits promptly", async () => {
        await app.type("\x03"); // the first Ctrl+C only clears the draft
        await app.waitGone("still here", { timeoutMs: 10000 });
        const { ms } = await app.quit();
        expect(ms < 2000, `quit took ${ms} ms`);
      });
    },
  },
  {
    id: "resize.relaunch-small",
    area: "resize",
    title: "Launching directly at 45x60 shows a working composer, and growing to 150x44 relayouts",
    async run(t) {
      const app = t.launch({ cols: 45, rows: 60 });
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await t.step("works at phone width from the start", async () => {
        await app.type("tiny");
        await app.waitFor("tiny");
        await app.press("Enter");
        await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      });
      await t.step("growing relayouts with the text intact", async () => {
        await app.resize(150, 44);
        await app.expectStable(undefined, { ms: 400 }); // the relayout paints over several frames; the old 45-wide text still matches until it ends
        await app.waitFor("Fake model reply.", { timeoutMs: 20000 });
        await app.waitFor("Message SyPi");
        expect(inkOf(await app.screen()) > 60, "screen is nearly blank");
      });
    },
  },
];
