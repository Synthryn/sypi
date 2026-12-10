// Minimal interface: panes and views open as fullscreen sheets, and a resize keeps the frame coherent.
import { expect } from "../lib/expect.mjs";
import { atSize, expectFooter, footerShows, idsOf, ready, rowsOf, slash } from "./minimal-kit.js";

const boundsOf = (app, id) => app.inspectFrame()?.nodes.find((n) => n.testId === id)?.bounds;

/**
 * A sheet covers the whole terminal: the dialog's bounds are the screen's. `widthOnly` is for a sheet
 * opened after a height change: SyTUI's auto footer keeps the cap of the height the app started at
 * (45x60 after 150x44 draws a 7- or 44-row sheet), a SyTUI defect these scenarios do not pin.
 */
async function expectSheet(app, id, { widthOnly = false } = {}) {
  await app.waitId(id);
  await app.expectStable(undefined, { ms: 500 });
  const { cols, rows } = await app.screen();
  const b = boundsOf(app, id);
  expect(
    b && b.col === 0 && b.row === 0 && b.width === cols && (widthOnly || b.height === rows),
    `${id} is not fullscreen on ${cols}x${rows}: ${JSON.stringify(b)}`,
  );
}

/** Back on the conversation: the sheet is gone, the footer is drawn and the composer has focus. */
async function expectConversation(app, sheetId) {
  await app.waitGone(sheetId);
  await app.expectFocused("composer-input");
  await app.expectStable(undefined, { ms: 500 });
  expectFooter(await app.screen());
}

export default [
  {
    id: "minimal.sheet-palette",
    area: "minimal",
    title: "Ctrl+K opens the palette as a fullscreen sheet and Esc returns to the composer",
    async run(t) {
      const app = await ready(t);
      await t.step("Ctrl+K: fullscreen sheet with the search focused", async () => {
        await app.press("Ctrl+K");
        await expectSheet(app, "modal-command-palette");
        await app.expectFocused("palette-search");
      });
      await t.step("Esc: the conversation and a focused composer", async () => {
        await app.press("Esc");
        await expectConversation(app, "modal-command-palette");
        await app.type("still mine");
        await app.waitFor("still mine");
      });
      await t.step("a second open and close is the same", async () => {
        await app.press("Ctrl+U");
        await app.press("Ctrl+K");
        await expectSheet(app, "modal-command-palette");
        await app.press("Esc");
        await expectConversation(app, "modal-command-palette");
      });
    },
  },
  {
    id: "minimal.sheet-settings",
    area: "minimal",
    title: "/settings opens a fullscreen sheet that a tap on Close dismisses back to the composer",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/settings");
      await t.step("settings fills the screen", async () => {
        await app.waitFor(/Search settings/u);
        await app.expectStable(undefined, { ms: 500 });
        const { cols, rows } = await app.screen();
        const close = boundsOf(app, "button-close");
        expect(close, "no Close button on the sheet");
        // The sheet's own top-right corner: it spans the screen, not a centred dialog.
        expect(
          close.col + close.width >= cols - 8 && close.row <= 2,
          `Close at ${JSON.stringify(close)} on ${cols}x${rows}`,
        );
        await app.expectFocused("settings-search");
      });
      await t.step("a phone tap on Close returns to the conversation", async () => {
        await app.tapId("button-close");
        await app.waitGone("settings-search");
        await app.expectFocused("composer-input");
        await app.expectStable(undefined, { ms: 500 });
        expectFooter(await app.screen());
        expect(!idsOf(app).includes("button-close"), "Close is still on screen");
      });
    },
  },
  {
    id: "minimal.resize",
    area: "minimal",
    title:
      "Resizing keeps the footer coherent, also with a sheet open, and typing still reaches the composer",
    async run(t) {
      const app = await ready(t);
      const first = app.size;
      const other = first.cols > 100 ? [45, 60] : [150, 44];
      await app.type("before");
      await app.waitFor("before");
      await t.step("to the other size", async () => {
        await app.resize(...other);
        const screen = await atSize(app, ...other);
        await footerShows(app, /fake-model · .*\/ws$/u);
        expect(
          rowsOf(screen).every((row) => row.length <= other[0]),
          "a row spills past the width",
        );
        await app.expectFocused("composer-input");
        await app.type(" after");
        await app.waitFor("before after");
      });
      await t.step("a sheet follows the new size", async () => {
        await app.press("Ctrl+K");
        await expectSheet(app, "modal-command-palette", { widthOnly: true });
        await app.resize(first.cols, first.rows);
        await atSize(app, first.cols, first.rows);
        await expectSheet(app, "modal-command-palette", { widthOnly: true });
        await app.press("Esc");
        await expectConversation(app, "modal-command-palette");
      });
      await t.step("back at the first size the composer kept its draft", async () => {
        await app.waitFor("before after");
        await footerShows(app, /fake-model · .*\/ws$/u);
      });
    },
  },
];
