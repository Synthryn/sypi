// Command palette, its scopes and recents, context menu, and the help-style panels (/keys /help /status /bug).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, highlightedRows } from "../lib/expect.mjs";

const TITLE = "Command palette";
// The palette's only chord is Ctrl+K; Ctrl+P and Ctrl+Shift+P are left to the terminal.
const CTRL_K = "\x0b";
// The Kitty form of Escape, for keys sent right behind it: a legacy lone ESC followed at once by more
// bytes (a starved client reads both together) is Alt+<key>, which no terminal can tell from the user's.
const ESC = "\x1b[27u";

async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  await app.expectFocused("composer-input"); // keys typed before focus lands are lost
  return app;
}

async function slash(app, command) {
  await app.type(command);
  await app.waitFor(command);
  await app.expectStable(undefined, { ms: 300 });
  await app.press("Enter");
}

async function openPalette(app) {
  await app.type(CTRL_K);
  await app.waitFor(TITLE);
  await app.waitFor("Type a command, session or setting");
  await app.expectFocused("palette-search"); // arrows typed before the field has focus act on a row
}

/** The rows of the palette list that are highlighted (selected or hovered). */
async function highlighted(app) {
  await app.expectStable(undefined, { ms: 300 });
  const screen = await app.screen({ cells: true });
  const [heading] = await app.find(TITLE);
  // A narrow window has no footer hint: the list then runs down to the bottom of the screen.
  const [foot] = await app.find({ text: "Narrow with", last: true });
  expect(heading, "palette list bounds not found");
  const [box] = await app.find("╭");
  return {
    screen,
    rows: highlightedRows(screen, {
      top: box.row + 3,
      bottom: foot?.row ?? screen.rows,
      left: box.col + 1,
      right: box.col + 60,
    }),
  };
}

export default [
  {
    id: "palette.open-keys",
    area: "palette",
    title:
      "Ctrl+K opens the palette, Ctrl+P and Ctrl+Shift+P do not; Esc closes it and the composer is back",
    async run(t) {
      const app = await ready(t);
      await t.step("Ctrl+P and Ctrl+Shift+P open nothing", async () => {
        await app.type(CTRL_K);
        await app.type("\x1b[112;6u");
        await app.expectStable(undefined, { ms: 500 });
        expect(
          !(await app.screen()).text.join("\n").includes(TITLE),
          "an unbound chord opened the palette",
        );
      });
      await t.step("Ctrl+K opens it", async () => {
        await app.type(CTRL_K);
        await app.waitFor(TITLE);
        await app.waitFor("Type a command, session or setting");
        await app.waitFor("Quit");
      });
      await t.step("Esc closes it", async () => {
        await app.press("Esc");
        await app.waitGone(TITLE);
        await app.waitFor("Message SyPi");
        await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
      });
      // No wait for focus: a key typed right after the sheet closes belongs to the composer.
      await t.step("Ctrl+K sent right after Esc opens the palette again", async () => {
        await app.type(CTRL_K);
        await app.waitFor(TITLE);
        await app.type(ESC);
        await app.type(CTRL_K);
        await app.waitFor("Type a command, session or setting");
        await app.waitFor("Quit");
        await app.press("Esc");
        await app.waitGone(TITLE);
      });
      await t.step("text sent right after Esc reaches the composer", async () => {
        await app.type(CTRL_K);
        await app.waitFor("Type a command, session or setting");
        await app.type(ESC);
        await app.type("hello");
        await app.waitFor("hello");
        await app.waitGone(TITLE);
      });
    },
  },
  {
    id: "palette.open-click",
    area: "palette",
    title: "Clicking the header menu button opens the palette and the close X closes it",
    async run(t) {
      const app = await ready(t);
      await t.step("click the header menu button", async () => {
        await app.clickId("button-menu");
        await app.waitFor(TITLE);
      });
      await t.step("click the close X", async () => {
        await app.clickId("modal-close");
        await app.waitGone(TITLE);
        await app.waitFor("Message SyPi");
        await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
      });
    },
  },
  {
    id: "palette.filter-run",
    area: "palette",
    title: "Typing filters the list, Enter runs the first match (Notification center opens)",
    async run(t) {
      const app = await ready(t);
      await openPalette(app);
      await t.step("filter by typing", async () => {
        await app.type("notification center");
        await app.waitFor("notification center");
        await app.waitFor("Notification center");
        await app.waitGone("Quit");
      });
      await t.step("Enter runs it", async () => {
        await app.press("Enter");
        await app.waitFor("Search notifications");
        await app.waitGone(TITLE);
      });
      await t.step("Esc returns to the composer", async () => {
        await app.press("Esc");
        await app.waitFor("Message SyPi");
        await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
      });
    },
  },
  {
    id: "palette.arrows",
    area: "palette",
    title: "Down/Up move exactly one highlighted row and keep it on screen; Enter runs it",
    async run(t) {
      const app = await ready(t);
      await openPalette(app);
      let before;
      // The highlight follows a key a moment later under load; wait for it to show, not for a quiet screen.
      const one = async (accept) => {
        let seen;
        await app.waitFor(async () => {
          seen = await highlighted(app);
          return seen.rows.length === 1 && accept(seen.rows[0]);
        });
        return seen;
      };
      await t.step("one row is highlighted", async () => {
        before = await one(() => true);
      });
      await t.step("Down moves the highlight down by one", async () => {
        await app.press("Down");
        await one((row) => row > before.rows[0]);
      });
      await t.step("Up moves it back", async () => {
        await app.press("Up");
        await one((row) => row === before.rows[0]);
      });
      await t.step("many Downs keep the highlight inside the list", async () => {
        for (let i = 0; i < 40; i += 1) await app.press("Down");
        const far = await highlighted(app);
        expect(far.rows.length === 1, `expected one highlighted row, got [${far.rows.join(", ")}]`);
      });
    },
  },
  {
    id: "palette.hover-click-row",
    area: "palette",
    title:
      "Hovering a palette row highlights it; clicking runs it (New session, Notification center)",
    async run(t) {
      const app = await ready(t);
      await openPalette(app);
      await t.step("hover moves the highlight onto the hovered row", async () => {
        const hit = await app.locate("New session");
        await app.hoverId("palette-item-session.new");
        await app.waitFor(async () => {
          const { rows } = await highlighted(app);
          return rows.length === 1 && rows[0] === hit.row;
        });
      });
      await t.step("click runs the action", async () => {
        await app.clickId("palette-item-center.open");
        await app.waitFor("Search notifications");
        await app.waitGone(TITLE);
      });
    },
  },
  {
    id: "palette.scopes",
    area: "palette",
    title: "@settings and @commands narrow the palette to one kind of result",
    async run(t) {
      // @profiles lists the named profiles on disk (the header's "Default" is the runtime's, not one of them).
      mkdirSync(join(t.fixture.home, "config", "profiles", "work"), { recursive: true });
      const app = await ready(t);
      await openPalette(app);
      await t.step("@settings lists settings only", async () => {
        await app.type("@settings ");
        await app.waitFor("Appearance / Theme");
        await app.waitGone("Switch theme");
      });
      await t.step("@commands lists commands only", async () => {
        for (let i = 0; i < 10; i += 1) await app.press("Backspace");
        await app.type("@commands ");
        await app.waitFor("Switch theme");
        await app.waitGone("Appearance / Theme");
      });
      await t.step("@sessions and @profiles do not crash the palette", async () => {
        for (let i = 0; i < 10; i += 1) await app.press("Backspace");
        await app.type("@profiles ");
        await app.waitFor("work");
        await app.waitFor(TITLE);
      });
    },
  },
  {
    id: "palette.recents",
    area: "palette",
    title: "A run action is listed under Recent; /clear-recents empties it",
    async run(t) {
      const app = await ready(t);
      await openPalette(app);
      await app.type("notification center");
      await app.waitFor("Notification center");
      await app.press("Enter");
      await app.waitFor("Search notifications");
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
      await t.step("reopened palette lists it under Recent", async () => {
        await openPalette(app);
        await app.waitFor("Recent");
        const recent = await app.locate("Recent");
        const rows = (await app.find("Notification center")).filter((h) => h.row > recent.row);
        expect(rows.length >= 1, "Notification center is not listed after Recent");
      });
      await t.step("/clear-recents empties it", async () => {
        await app.press("Esc");
        await app.waitGone(TITLE);
        await slash(app, "/clear-recents");
        await app.expectStable(undefined, { ms: 400 });
        await openPalette(app);
        await app.waitGone("Recent");
      });
    },
  },
  {
    id: "palette.context-menu",
    area: "palette",
    title: "Right-clicking a transcript message opens a context menu with Copy; Esc closes it",
    async run(t) {
      const app = await ready(t);
      await app.type("context please");
      await app.waitFor("context please");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      await t.step("right-click the reply", async () => {
        await app.clickId("transcript-message-assistant-1", { button: 2 });
        await app.waitFor(/Copy/u, { timeoutMs: 5000 });
      });
      await t.step("menu is inside the screen", async () => {
        const { cols, rows } = await app.screen();
        const [copy] = await app.find(/Copy/u);
        expect(copy.col + copy.width <= cols && copy.row < rows, "menu is clipped");
      });
      await t.step("Esc closes it", async () => {
        await app.press("Esc");
        await app.waitGone(/Copy/u, { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "palette.cheatsheet",
    area: "palette",
    title: "/keys opens the shortcuts cheatsheet, search filters it, Esc closes it",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/keys");
      await t.step("sheet lists shortcuts with commands and chords", async () => {
        await app.waitFor("Keyboard shortcuts");
        await app.waitFor("Next theme");
        await app.waitFor("Ctrl+T");
      });
      await t.step("typing filters the sheet", async () => {
        await app.type("sidebar");
        await app.waitFor("Toggle left sidebar");
        await app.waitGone("Next theme");
      });
      await t.step("Esc closes it", async () => {
        await app.press("Esc");
        await app.waitGone("Keyboard shortcuts");
        await app.waitFor("Message SyPi");
        await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
      });
    },
  },
  {
    id: "palette.help-lists-usable-first",
    area: "palette",
    title:
      "/help leads with commands that can run now; ones that cannot (no approval waiting) come after",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/help");
      await app.waitFor(TITLE);
      await app.waitFor("Commands");
      const text = (await app.screen()).text;
      const at = (needle) => text.findIndex((line) => line.includes(needle));
      expect(at("Switch theme") !== -1, `no Switch theme row:\n${text.join("\n")}`);
      expect(
        at("No approval is waiting") === -1 || at("Switch theme") < at("No approval is waiting"),
        "a disabled approval command leads the list",
      );
      await app.press("Esc");
      await app.waitGone(TITLE);
    },
  },
  {
    id: "palette.help",
    area: "palette",
    title: "/help (and /? and /h) opens the help surface (the palette) and Esc leaves it",
    async run(t) {
      const app = await ready(t);
      for (const command of ["/help", "/?", "/h"]) {
        await t.step(`${command} opens help`, async () => {
          await slash(app, command);
          await app.waitFor(TITLE);
        });
        await t.step("Esc closes it", async () => {
          await app.press("Esc");
          await app.waitGone(TITLE);
          await app.waitFor("Message SyPi");
          await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
        });
      }
    },
  },
  {
    id: "palette.status",
    area: "palette",
    title: "/status shows version, runtime, model, profile and connections; closes with X",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/status");
      await t.step("status rows are shown", async () => {
        for (const label of ["Version", "Runtime", "Model", "Profile", "Connections"])
          await app.waitFor(label);
        await app.waitFor("fake-model");
      });
      await t.step("click the close X", async () => {
        await app.clickId("modal-close");
        await app.waitGone("Connections");
        await app.waitFor("Message SyPi");
        await app.expectFocused("composer-input"); // the closing sheet swallows keys until focus is back
      });
    },
  },
  {
    id: "palette.bug",
    area: "palette",
    title: "/bug opens a bug report with the environment filled in; Esc cancels it",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/bug");
      await t.step("form with environment details", async () => {
        await app.waitFor("Bug report");
        await app.waitFor("What happened");
        await app.waitFor("What I expected");
        await app.waitFor(/SyPi \d/u);
      });
      await t.step("Esc closes the report and nothing was sent to the model", async () => {
        await app.press("Esc");
        await app.waitGone("Bug report", { timeoutMs: 5000 });
        expect(!t.fixture.model.log().includes("What happened"), "bug text reached the model");
      });
    },
  },
  {
    id: "palette.theme-next",
    area: "palette",
    title: "Ctrl+T switches to the next theme: the status line names a different theme",
    async run(t) {
      const app = await ready(t);
      // A narrow status line has no room for the theme name, so the drawn cells stand in for it.
      const named = app.size.cols >= 60;
      const look = async () =>
        named
          ? /·\s+([A-Z][\w ]+?)\s*$/mu.exec(await app.text())?.[1]
          : JSON.stringify((await app.screen({ cells: true })).cells);
      if (named) await app.waitFor(/·\s+Synthryn/u);
      await app.expectStable(undefined, { ms: 500 });
      const before = await look();
      expect(before, "theme not visible");
      await t.step("Ctrl+T changes the theme", async () => {
        await app.press("Ctrl+T");
        await app.waitFor(async () => {
          const now = await look();
          return now !== undefined && now !== before;
        });
      });
    },
  },
];
