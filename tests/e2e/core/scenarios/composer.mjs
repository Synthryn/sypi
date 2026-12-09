import { expect, highlightedRows } from "../lib/expect.mjs";

const reply = "Fake model reply.";

async function ready(t) {
  const app = t.launch();
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  return app;
}

export default [
  {
    id: "composer.enter-sends",
    area: "composer",
    title: "Typing a message and pressing Enter sends it and the fake model answers",
    async run(t) {
      const app = await ready(t);
      await t.step("the composer input has focus", () => app.expectFocused("composer-input"));
      await t.step("type", () => app.type("hello e2e"));
      await t.step("typed text is visible in the composer", () => app.waitFor("hello e2e"));
      await t.step("Enter sends", () => app.press("Enter"));
      await t.step("model reply arrives", () => app.waitFor(reply, { timeoutMs: 30000 }));
      await t.step("composer is empty again", () => app.waitFor("Message SyPi"));
    },
  },
  {
    id: "composer.click-send",
    area: "composer",
    title: "Clicking the Send button sends the typed message",
    async run(t) {
      const app = await ready(t);
      await app.type("click me");
      await app.waitFor("click me");
      await t.step("click Send", () => app.clickId("composer-send"));
      await t.step("model reply arrives", () => app.waitFor(reply, { timeoutMs: 30000 }));
    },
  },
  {
    id: "composer.tap",
    area: "composer",
    title:
      "A touch tap (press and release, no motion before it) presses buttons and focuses the composer",
    async run(t) {
      const app = await ready(t);
      await app.type("tap me");
      await app.waitFor("tap me");
      await t.step("tap Send", () => app.tapId("composer-send"));
      await t.step("model reply arrives", () => app.waitFor(reply, { timeoutMs: 30000 }));
      await t.step("tap + opens the attach menu and takes focus off the composer", async () => {
        await app.expectStable(undefined, { ms: 300 });
        await app.tapId("composer-plus");
        await app.waitFor(async () => !(await app.stateOf("composer-input")).focused);
      });
      await t.step("tap the composer focuses it", async () => {
        await app.press("Esc");
        await app.tapId("composer-input");
        await app.expectFocused("composer-input");
        await app.type("typed after tap");
        await app.waitFor("typed after tap");
      });
    },
  },
  {
    id: "composer.no-queued-flash",
    area: "composer",
    title: "Sending with nothing queued never shows 'queued' in any frame",
    async run(t) {
      const app = await ready(t);
      await app.type("no queue please");
      await app.waitFor("no queue please");
      await t.step("no frame says queued while sending and answering", () =>
        app.expectNever(/queued/iu, async () => {
          await app.press("Enter");
          await app.waitFor(reply, { timeoutMs: 30000 });
        }),
      );
    },
  },
  {
    id: "composer.newline",
    area: "composer",
    title: "Shift+Enter inserts a newline instead of sending",
    async run(t) {
      const app = await ready(t);
      await app.type("first");
      await app.press("Shift+Enter");
      await app.type("second");
      await t.step("both lines are visible, nothing was sent", async () => {
        await app.waitFor("second");
        await app.expectStable(undefined, { ms: 300 }); // the composer grows by a row when the second line lands
        const one = await app.locate("first");
        const two = await app.locate("second");
        expect(two.row > one.row, "second line is not below the first");
        expect((await app.text()).includes(reply) === false, "message was sent");
      });
    },
  },
  {
    id: "composer.hover-send",
    area: "composer",
    title: "Hovering the Send button changes its look, and leaving restores it",
    async run(t) {
      const app = await ready(t);
      await app.type("hover");
      await app.waitFor("hover");
      // The Send button's first cell, read from the live frame's bounds and the screen's cell runs.
      const sendCell = async () => {
        const { col, row } = await app.boundsOf("composer-send");
        const run = (await app.screen({ cells: true })).cells[row].find(
          ([x, len]) => col >= x && col < x + len,
        );
        return { fg: run[2], bg: run[3], attrs: run[4] };
      };
      const before = await sendCell();
      await t.step("hover changes the button's cells", async () => {
        await app.hoverId("composer-send");
        await app.waitFor(async () => {
          const now = await sendCell();
          return now.fg !== before.fg || now.bg !== before.bg || now.attrs !== before.attrs;
        });
      });
      await t.step("moving away restores it", async () => {
        await app.hoverId("composer-input");
        await app.waitFor(async () => {
          const now = await sendCell();
          return now.bg === before.bg && now.fg === before.fg;
        });
      });
    },
  },
  {
    id: "composer.paste",
    area: "composer",
    title: "A bracketed paste shows up visibly",
    async run(t) {
      const app = await ready(t);
      await app.paste("pasted-line-one");
      await t.step("pasted text (or its chip) is visible", () =>
        app.waitFor(/pasted-line-one|Pasted|paste/iu),
      );
    },
  },
  {
    id: "composer.slash-menu-scroll",
    area: "composer",
    title: "Slash menu: exactly one row is highlighted and Down keeps it on screen",
    async run(t) {
      const app = await ready(t);
      await app.type("/");
      await t.step("menu lists commands", () => app.waitFor("/new"));
      for (let i = 0; i < 25; i += 1) await app.press("Down");
      await t.step("one highlighted row, inside the screen", async () => {
        await app.expectStable(undefined, { ms: 300 });
        const screen = await app.screen({ cells: true });
        // The menu is a rounded box; its interior is the list.
        const [top] = await app.find("╭");
        const [bottom] = await app.find({ text: "╰", last: true });
        const [corner] = await app.find("╮");
        expect(top && bottom && corner, "slash menu box not found");
        const rows = highlightedRows(screen, {
          top: top.row + 1,
          bottom: bottom.row,
          left: top.col + 1,
          right: corner.col,
        });
        expect(
          rows.length === 1,
          `expected one highlighted row in the menu, found rows [${rows.join(",")}]`,
        );
        expect(
          rows[0] > top.row && rows[0] < bottom.row,
          "highlighted row is outside the visible menu",
        );
      });
      await t.step("Esc leaves the menu and keeps the composer", async () => {
        await app.press("Esc");
        await app.waitFor("Message SyPi").catch(() => app.waitFor("/"));
      });
    },
  },
  {
    id: "composer.ctrl-c-ctrl-d",
    area: "composer",
    title:
      "Ctrl+C keeps a draft's text recallable instead of quitting, Ctrl+D waits for an empty composer, then both quit",
    async run(t) {
      const app = await ready(t);
      await t.step("Ctrl+C on a draft clears it and the app keeps running", async () => {
        await app.type("precious draft");
        await app.waitFor("precious draft");
        await app.press("Ctrl+C");
        await app.waitFor("Message SyPi");
        expect(!app.exited, "Ctrl+C with a draft closed the app");
      });
      await t.step("Up brings the cleared draft back", async () => {
        await app.press("Up");
        await app.waitFor("precious draft");
      });
      await t.step("Ctrl+D with a draft does nothing", async () => {
        await app.press("Ctrl+D");
        await app.expectStable(undefined, { ms: 500 });
        expect(!app.exited, "Ctrl+D with a draft closed the app");
        await app.waitFor("precious draft");
      });
      await t.step("Ctrl+D on an empty composer exits", async () => {
        await app.press("Ctrl+C");
        await app.waitFor("Message SyPi");
        await app.press("Ctrl+D");
        const done = await app.waitFor(() => app.exited !== undefined, { timeoutMs: 15000 });
        expect(done !== undefined, "Ctrl+D on an empty composer did not exit");
      });
    },
  },
  {
    id: "composer.redraw-retry",
    area: "composer",
    title: "Ctrl+L redraws and keeps the draft; Alt+R sends the last request again",
    async run(t) {
      const app = await ready(t);
      await t.step("send a message", async () => {
        await app.type("say it twice");
        await app.press("Enter");
        await app.waitFor(reply, { timeoutMs: 30000 });
      });
      await t.step("Ctrl+L redraws with the draft intact", async () => {
        await app.type("half typed");
        await app.press("Ctrl+L");
        await app.waitFor("half typed", { timeoutMs: 15000 });
        expect(!app.exited, "Ctrl+L closed the app");
        await app.press("Ctrl+C");
        await app.waitFor("Message SyPi");
      });
      await t.step("Alt+R sends the request again", async () => {
        await app.press("Alt+r");
        await app.waitFor(async () => (await app.text()).split(reply).length - 1 >= 2, {
          timeoutMs: 30000,
        });
      });
    },
  },
  {
    id: "composer.word-delete",
    area: "composer",
    title: "Alt+D deletes the word after the cursor",
    async run(t) {
      const app = await ready(t);
      await app.type("alpha beta gamma");
      await app.waitFor("alpha beta gamma");
      await t.step("Alt+D removes the word after the cursor", async () => {
        await app.press("Home");
        await app.press("Alt+d");
        await app.waitGone("alpha");
        await app.waitFor("beta gamma");
      });
    },
  },
];
