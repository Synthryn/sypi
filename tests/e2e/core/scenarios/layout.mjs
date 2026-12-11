// Layout: what a launched app looks like at each size, chrome (status line, header, sidebars, focus regions),
// modals, mouse and keyboard in lists, tooltips and empty states.
import { expect, expectInside, expectNoOverlap, highlightedRows } from "../lib/expect.mjs";

const F6 = "\x1b[17~";
const SHIFT_F6 = "\x1b[17;2~";
// Ctrl+Alt+B has no legacy byte; the harness sends the Kitty CSI u form for it.
const CTRL_ALT_B = "Ctrl+Alt+B";

async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  // The composer draws on a stand-in session while the runtime starts, and the header names no
  // profile or model yet; the status line's runtime segment reads "status line" until it attaches.
  await app.waitFor(/✓ runtime/u);
  return app;
}

async function slash(app, command) {
  await app.expectFocused("composer-input"); // an overlay still closing swallows the first keys
  await app.expectStable(undefined, { ms: 300 });
  await app.type(command);
  await app.waitFor(command);
  await app.expectStable(undefined, { ms: 300 });
  await app.press("Enter");
}

/** Everything a main screen must satisfy at any size. */
async function expectMainScreen(app, size, { composer = true } = {}) {
  await app.expectStable(undefined, { ms: 500 });
  const text = await app.text();
  const lines = text.split("\n");
  expect(!/Quick actions/iu.test(text), "a Quick actions block is on the screen");
  expect(
    !lines.some((line) => /^\s*Image\s*$/u.test(line)),
    "a stray 'Image' label is on the screen",
  );
  expect(
    !lines.slice(0, 3).some((line) => /Default\s+×|\S\s+×\s+\S+\s+×/u.test(line)),
    `a top tab bar is shown:\n${lines.slice(0, 3).join("\n")}`,
  );
  if (!composer) return;
  const input = await app.locate("Message SyPi");
  const send = await app.locate({ text: "Send", last: true });
  expectInside(input, size, "composer placeholder");
  expectInside(send, size, "Send button");
  expectNoOverlap(input, send, "composer text and Send button");
  const status = await app.locate(/runtime/u);
  expect(status.row >= size.rows - 2, `status line is not at the bottom (row ${status.row})`);
  expect(status.row > input.row, "status line is not below the composer");
  expectInside(status, size, "status line");
  const clipped = lines.filter((line) => line.length > size.cols);
  expect(clipped.length === 0, "a screen row is wider than the terminal");
}

const SIZES = [
  [150, 44],
  [250, 70],
  [80, 24],
  [45, 60],
];

const sizeScenarios = SIZES.map(([cols, rows]) => ({
  id: `layout.size-${cols}x${rows}`,
  area: "layout",
  title: `At ${cols}x${rows}: composer and status line visible and apart, no top tab bar, no Quick actions, no 'Image' label`,
  async run(t) {
    const app = await ready(t, { cols, rows });
    await t.step("fresh home", () => expectMainScreen(app, { cols, rows }));
    await t.step("after a turn the transcript fits too", async () => {
      await app.type("size check");
      await app.waitFor("size check");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      await expectMainScreen(app, { cols, rows });
      expectInside(await app.locate("Fake model reply."), { cols, rows }, "reply");
    });
    await t.step("a modal fits and closes", async () => {
      await slash(app, "/status");
      await app.waitFor("Connections");
      const [close] = await app.find({ text: "✕", nth: 0 });
      expect(close, "modal has no close button");
      expectInside(close, { cols, rows }, "close button");
      for (const label of ["Version", "Runtime", "Model"])
        expectInside(await app.locate(label), { cols, rows }, label);
      await app.press("Esc");
      await app.waitGone("Connections");
      await expectMainScreen(app, { cols, rows });
    });
  },
}));

/** The one highlighted provider: contiguous rows (an item may be a title plus a subtitle) inside the list. */
function oneItem(screen) {
  const rows = highlightedRows(screen, { top: 4, bottom: screen.rows - 3 });
  const ok =
    rows.length >= 1 &&
    rows.length <= 3 &&
    rows.at(-1) - rows[0] === rows.length - 1 &&
    rows[0] >= 4 &&
    rows[0] < screen.rows - 2;
  return ok ? rows.map((y) => screen.text[y].trim()).join("\n") : undefined;
}

export default [
  ...sizeScenarios,
  {
    id: "layout.statusline",
    area: "layout",
    title: "Status line shows runtime, workspace, state and theme; each segment is on one row",
    async run(t) {
      const app = await ready(t);
      // A narrow window keeps the state on the bar, puts the workspace on its own row and drops the theme.
      const wide = app.size.cols >= 60;
      const status = await app.locate(/✓ runtime/u);
      const screen = await app.screen();
      const row = screen.text[status.row];
      await t.step("segments", () => {
        expect(
          wide
            ? row.includes(t.fixture.workspace)
            : screen.text.some((l) => l.includes(t.fixture.workspace)),
          `workspace missing from the status line: ${row}`,
        );
        expect(/idle/u.test(row), `state missing: ${row}`);
        expect(!wide || /Synthryn/u.test(row), `theme missing: ${row}`);
      });
      await t.step("state follows a turn: idle -> idle again after the reply", async () => {
        await app.type("status");
        await app.press("Enter");
        await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
        await app.waitFor(/runtime[^\n]*idle/u);
      });
      if (!wide) return;
      await t.step(
        "clicking the theme segment opens nothing (it is a label, not a control)",
        async () => {
          await app.expectStable(undefined, { ms: 300 });
          await app.click(/Synthryn/u); // no id to click: it has no action
          await app.expectStable(undefined, { ms: 300 });
          const after = await app.screen();
          expect(
            /Synthryn/u.test(after.text[status.row] ?? ""),
            "the status line lost its theme segment",
          );
          expect((await app.find("╭")).length === 0, "a menu or dialog opened");
          expect(/Message SyPi/u.test(after.text.join("\n")), "the composer went away");
        },
      );
    },
  },
  {
    id: "layout.header-title",
    area: "layout",
    title: "header.showTitle puts SyPi beside the mark",
    fixture: { settings: "[header]\nshowTitle = true\n" },
    async run(t) {
      const app = await ready(t);
      await t.step("the title shows beside the mark", async () => {
        await app.expectStable(undefined, { ms: 500 });
        const top = (await app.screen()).text.slice(0, 3).join("\n");
        expect(/◇\s*SyPi/u.test(top), `SyPi missing beside the mark:\n${top}`);
      });
    },
  },
  {
    id: "layout.header",
    area: "layout",
    title: "Header shows the app, profile and model with menu and settings buttons that work",
    async run(t) {
      const app = await ready(t);
      await t.step("header content", async () => {
        await app.expectStable(undefined, { ms: 500 });
        const top = (await app.screen()).text.slice(0, 3).join("\n");
        // A narrow header drops the profile name; the title is off by default (header.showTitle).
        for (const part of app.size.cols < 60
          ? ["◇", "fake-model", "☰", "⚙"]
          : ["◇", "Default", "fake-model", "☰", "⚙"])
          expect(top.includes(part), `${part} missing from the header:\n${top}`);
        expect(!top.includes("SyPi"), `the title shows by default:\n${top}`);
      });
      await t.step("the gear opens Settings", async () => {
        await app.clickId("button-settings");
        await app.waitFor("Search settings");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "layout.sidebars",
    area: "layout",
    title:
      "Ctrl+B and Ctrl+Alt+B toggle the sidebars without hiding the composer; toggling twice restores",
    async run(t) {
      const app = await ready(t);
      const size = app.size;
      // The text is compared whole, so it is taken once the landing is complete: its artwork decodes
      // after the composer is up and arrives late under load (this window is tall enough to draw it).
      await app.waitFor(/[\u2801-\u28ff]/u);
      await app.expectStable(undefined, { ms: 400 });
      for (const [name, bytes] of [
        ["left (Ctrl+B)", "Ctrl+B"],
        ["right (Ctrl+Alt+B)", CTRL_ALT_B],
      ]) {
        const before = await app.text();
        await t.step(`${name} changes the layout`, async () => {
          await app.press(bytes);
          await app.waitFor(async () => (await app.text()) !== before, { timeoutMs: 5000 });
          await app.expectStable(undefined, { ms: 400 });
          expectInside(await app.locate("Message SyPi"), size, "composer");
          expectInside(await app.locate({ text: "Send", last: true }), size, "Send");
        });
        await t.step(`${name} again restores it`, async () => {
          await app.press(bytes);
          await app.waitFor(async () => (await app.text()) === before, { timeoutMs: 5000 });
        });
      }
    },
  },
  {
    id: "layout.focus-regions",
    area: "layout",
    title: "F6 / Shift+F6 move focus between regions and come back to the composer",
    async run(t) {
      const app = await ready(t);
      await app.type("hello");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 500 });
      await app.expectFocused("composer-input");
      await t.step("F6 moves focus off the composer", async () => {
        await app.type(F6);
        await app.waitFor(() => app.inspectFrame()?.focused !== "composer-input");
      });
      await t.step("Shift+F6 brings it back to the composer", async () => {
        await app.type(SHIFT_F6);
        await app.expectFocused("composer-input");
      });
      await t.step("typing still lands in the composer", async () => {
        await app.type("focus ok");
        await app.waitFor("focus ok");
      });
    },
  },
  {
    id: "layout.modal-sizes",
    area: "layout",
    title:
      "Modals have a close button inside the screen, close with it and Esc, and do not drift on resize",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/status");
      await app.waitFor("Connections");
      const start = app.size;
      const first = await app.locate({ text: "✕", nth: 0 });
      const title = await app.locate("Version");
      await t.step("resize and back keeps the modal where it was", async () => {
        await app.resize(190, 55);
        await app.waitFor("Connections");
        await app.resize(start.cols, start.rows);
        await app.waitFor("Connections");
        await app.expectStable(undefined, { ms: 500 });
        const again = await app.locate({ text: "✕", nth: 0 });
        const row = await app.locate("Version");
        expect(
          again.col === first.col && again.row === first.row && row.row === title.row,
          `the modal moved: close ${first.col},${first.row} -> ${again.col},${again.row}`,
        );
      });
      await t.step("the close button closes it", async () => {
        await app.clickId("modal-close");
        await app.waitGone("Connections");
        await app.expectFocused("composer-input");
      });
      await t.step("another modal opens at a standard size and Esc closes it", async () => {
        await slash(app, "/mcp");
        await app.waitFor("MCP servers");
        await app.press("Esc");
        await app.waitGone("MCP servers");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "layout.mouse",
    area: "layout",
    title:
      "Hover highlights exactly the hovered list row, the wheel scrolls a modal list, a click focuses the composer",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/login");
      await app.waitFor("Search providers");
      await t.step("hover moves a single highlight onto the hovered row", async () => {
        await app.hoverId("provider-row-groq:api-key");
        await app.waitFor(async () => {
          const hit = (await app.find("Groq"))[0];
          const screen = await app.screen({ cells: true });
          const rows = highlightedRows(screen, { top: 4, bottom: screen.rows - 3 });
          return hit && rows.length >= 1 && rows.every((r) => Math.abs(r - hit.row) <= 1);
        });
        await app.hoverId("provider-row-deepseek:api-key");
        await app.waitFor(async () => {
          const hit = (await app.find("DeepSeek"))[0];
          const screen = await app.screen({ cells: true });
          const rows = highlightedRows(screen, { top: 4, bottom: screen.rows - 3 });
          return hit && rows.length >= 1 && rows.every((r) => Math.abs(r - hit.row) <= 1);
        });
      });
      await t.step("the wheel scrolls the list", async () => {
        const before = await app.locate("Anthropic subscription");
        await app.scroll("Groq", "down", 8);
        await app.waitFor(async () => {
          const [now] = await app.find("Anthropic subscription");
          return now === undefined || now.row < before.row;
        });
      });
      await t.step("closing returns the composer, a click on it focuses it", async () => {
        await app.press("Esc");
        await app.waitFor("Message SyPi");
        await app.clickId("composer-input");
        await app.type("clicked in");
        await app.waitFor("clicked in");
      });
    },
  },
  {
    id: "layout.keyboard-lists",
    area: "layout",
    title:
      "Down/End/Home/PageDown/PageUp in the provider list keep exactly one highlighted item on screen",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/login");
      await app.waitFor("Search providers");
      // The search field draws before the runtime's provider list arrives.
      await app.waitGone("Loading providers...");
      // Each key is checked once its own change is drawn: a quiet spell proves nothing on a busy
      // machine, where the app can stall mid-way through the keys it was sent.
      const onScreen = (done) =>
        app.waitFor((screen) => {
          const now = oneItem(screen);
          return now !== undefined && done(now) ? now : undefined;
        });
      const first = await t.step("one row is highlighted to begin with", () =>
        onScreen(() => true),
      );
      await t.step("40 Downs keep it visible", async () => {
        let at = first;
        for (let i = 0; i < 40; i += 1) {
          await app.press("Down");
          const before = at;
          at = await onScreen((now) => now !== before);
        }
      });
      // Home and End belong to the search field's caret; the list goes back to its first item.
      await t.step("End and Home", async () => {
        await app.press("End");
        await onScreen((now) => now === first);
        await app.press("Home");
        await app.expectStable(undefined, { ms: 300 });
        await onScreen((now) => now === first);
      });
      await t.step("PageDown and PageUp", async () => {
        await app.press("PageDown");
        await onScreen((now) => now !== first);
        await app.press("PageUp");
        await onScreen((now) => now === first);
      });
    },
  },
  {
    id: "layout.tooltips",
    area: "layout",
    title: "A hovered button shows no tooltip; the keyboard focus tints it",
    async run(t) {
      const app = await ready(t);
      await app.expectStable(undefined, { ms: 500 });
      for (const [id, name] of [
        ["button-menu", "header menu button"],
        ["composer-model", "composer model button"],
      ])
        await t.step(`hovering the ${name} adds nothing to the screen`, async () => {
          const before = await app.text();
          await app.hoverId(id);
          await app.expectStable(undefined, { ms: 700 });
          expect((await app.text()) === before, `a tooltip appeared over the ${name}`);
          await app.hover(/Enter to send|Message SyPi/u);
        });
      await t.step("F6 enters the header and tints the focused menu button", async () => {
        const rest = (await app.styleOf("\u2630")).bg;
        await app.press("F6");
        await app.expectStable(undefined, { ms: 300 });
        const focused = (await app.styleOf("\u2630")).bg;
        expect(focused !== rest, `the focused menu button keeps its resting fill ${rest}`);
      });
    },
  },
  {
    id: "layout.toasts",
    area: "layout",
    title: "A toast leaves the screen once its time is up and does not outstay its progress",
    timeoutMs: 90000,
    async run(t) {
      const app = await ready(t);
      await slash(app, "/theme nonesuch");
      await app.waitFor("unknown theme: nonesuch");
      await t.step("the message goes away by itself", () =>
        app.waitGone("unknown theme: nonesuch", { timeoutMs: 40000 }),
      );
    },
  },
  {
    id: "layout.empty-states",
    area: "layout",
    title: "Empty lists say so: jobs, agents, MCP servers, extensions, earlier sessions",
    async run(t) {
      const app = await ready(t);
      for (const [command, says] of [
        ["/agents", "No agents yet."],
        ["/mcp", "No MCP servers configured."],
        ["/extensions", "No plugins installed."],
      ]) {
        await t.step(`${command} says: ${says}`, async () => {
          await slash(app, command);
          await app.waitFor(says);
          await app.press("Esc");
          await app.press("Esc");
          await app.waitFor("Message SyPi");
        });
      }
      await t.step("/jobs says there are none", async () => {
        await slash(app, "/jobs");
        await app.waitFor("No background jobs yet.");
      });
      await t.step("/resume lists no earlier sessions", async () => {
        await app.waitGone("No background jobs yet.", { timeoutMs: 30000 }).catch(() => {});
        await slash(app, "/resume");
        await app.waitFor(/No (earlier )?sessions|Nothing to resume|no sessions/iu);
      });
    },
  },
];
