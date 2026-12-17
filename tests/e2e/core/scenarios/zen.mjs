// Zen interface (`ui.mode = "zen"`): the launch screen, the one status row and its segments,
// a turn written once into the scrollback, and `/ui` switching and remembering the choice.
import { expect } from "../lib/expect.mjs";
import {
  FULL_CHROME,
  REPLY,
  atSize,
  countRows,
  expectFooter,
  footerShows,
  idsOf,
  ready,
  rowsOf,
  slash,
} from "./zen-kit.js";
import { approval, echoStep, send } from "./kit.js";

const WS = /\/ws\b/u;

export default [
  {
    id: "zen.launch",
    area: "zen",
    title:
      "--set ui.mode=zen lands on the welcome, a composer and one status row, no header or sidebars",
    async run(t) {
      const app = await ready(t);
      await t.step("welcome names the product, model and workspace", async () => {
        await app.waitFor(/SyPi v\d/u);
        await app.waitId("transcript-model");
        await app.waitFor(/Model: fake-model/u);
        await app.waitFor(WS); // at 45 columns only the status row has room for the path
      });
      await t.step("no header, sidebar or Full chrome", async () => {
        await app.expectStable(undefined, { ms: 500 });
        const chrome = idsOf(app).filter((id) => FULL_CHROME.test(id) || id === "composer-send");
        expect(chrome.length === 0, `Full chrome on screen: ${chrome.join(", ")}`);
        const text = rowsOf(await app.screen());
        expect(
          !text.some((row) => /Default|Synthryn Dark|✓ runtime/u.test(row)),
          "Full header or status text",
        );
        expect(
          text.slice(0, 3).every((row) => row === ""),
          `content above the footer:\n${text.slice(0, 3).join("\n")}`,
        );
      });
      await t.step("composer and one status row with the default segments", async () => {
        const rows = await footerShows(app, /^\s*fake-model · .*\/ws$/u);
        expect(
          rows.filter((row) => /^\s*fake-model ·/u.test(row)).length === 1,
          "more than one status row",
        );
      });
    },
  },
  {
    id: "zen.segments",
    area: "zen",
    title:
      "statusline.left and separator order the zen row, and a narrow window drops the lowest priority segment",
    async run(t) {
      const app = await ready(t, {
        args: [
          "--set",
          "statusline.left=workspace,model",
          "--set",
          "statusline.priority=workspace,model",
          "--set",
          "statusline.separator= | ",
        ],
      });
      const [cols, rows] = [app.size.cols, app.size.rows];
      await t.step("listed order and separator", async () => {
        await footerShows(app, /\/ws \| fake-model$/u);
      });
      await t.step("30 columns drop the right-hand segment", async () => {
        await app.resize(30, 60);
        const screen = await atSize(app, 30, 60);
        const last = rowsOf(screen).at(-1);
        expect(
          WS.test(last) && !last.includes("fake-model") && !last.includes("|"),
          `row ${JSON.stringify(last)}`,
        );
      });
      await t.step("widening brings it back", async () => {
        await app.resize(cols, rows);
        await atSize(app, cols, rows);
        await footerShows(app, /\/ws \| fake-model$/u);
      });
    },
  },
  {
    id: "zen.turn-once",
    area: "zen",
    title:
      "A sent turn is written once into the transcript, with no message buttons, and again turns do not rewrite it",
    async run(t) {
      const app = await ready(t);
      await app.type("first question");
      await app.waitFor("first question");
      await app.press("Enter");
      await app.waitFor(REPLY, { timeoutMs: 30000 });
      await t.step("one copy of the question and the reply", async () => {
        await app.waitFor(
          (s) => !s.live && countRows(s, REPLY) === 1 && countRows(s, "first question") === 1,
        );
        await app.expectStable(undefined, { ms: 800 });
        const screen = await app.screen();
        expect(countRows(screen, REPLY) === 1, "the reply is not on screen exactly once");
        expect(
          countRows(screen, "first question") === 1,
          "the question is not on screen exactly once",
        );
      });
      await t.step("no message buttons, also with the pointer over the reply", async () => {
        await app.hover(REPLY);
        await app.expectStable(undefined, { ms: 400 });
        const ids = idsOf(app).filter(
          (id) => /^(message-action|transcript-message)/u.test(id) || id.startsWith("button-"),
        );
        expect(ids.length === 0, `message buttons: ${ids.join(", ")}`);
      });
      await t.step("a second turn leaves the first as it was", async () => {
        await app.type("second question");
        await app.waitFor("second question");
        await app.press("Enter");
        await app.waitFor(
          (s) => !s.live && countRows(s, REPLY) === 2 && countRows(s, "second question") === 1,
          { timeoutMs: 30000 },
        );
        await app.expectStable(undefined, { ms: 800 });
        const screen = await app.screen();
        expect(countRows(screen, "first question") === 1, "the first question was written again");
        expect(countRows(screen, REPLY) === 2, "a reply was written twice");
        expectFooter(screen);
      });
    },
  },
  {
    id: "zen.deny",
    area: "zen",
    title:
      "A denied command never runs, its refusal is written once into the transcript, and the composer works after",
    fixture: { scripts: { "run echo": { steps: [echoStep], final: "Echo finished." } } },
    async run(t) {
      const app = await ready(t);
      await send(app, "please run echo");
      await approval(app);
      await app.press("Ctrl+X");
      await t.step("the refusal is written once and the command never ran", async () => {
        await app.waitFor("You denied this request", { timeoutMs: 20000 });
        await app.waitFor((s) => !s.live && countRows(s, "You denied this request") === 1, {
          timeoutMs: 20000,
        });
        await app.expectStable(undefined, { ms: 800 });
        const screen = await app.screen();
        expect(
          countRows(screen, "You denied this request") === 1,
          "the refusal is not written once",
        );
        expect(!rowsOf(screen).some((row) => row.includes("exit 0")), "the denied command ran");
        expect(!rowsOf(screen).some((row) => /Allow once/u.test(row)), "the card is still asking");
        expectFooter(screen);
      });
    },
  },
  {
    id: "zen.ui-toggle",
    area: "zen",
    title: "/ui switches Full -> Zen -> Full and each choice is still there after a restart",
    async run(t) {
      const full = await ready(t, { zen: false });
      await t.step("Full has its header buttons", async () => {
        await full.expectStable(undefined, { ms: 500 });
        expect(
          idsOf(full).some((id) => FULL_CHROME.test(id)),
          "Full shows no header or status buttons",
        );
      });
      await t.step("/ui turns it into Zen in the same session", async () => {
        await slash(full, "/ui");
        await full.waitFor(
          (s) =>
            !s.live &&
            !idsOf(full).some((id) => FULL_CHROME.test(id)) &&
            idsOf(full).includes("transcript-model"),
          { timeoutMs: 20000 },
        );
        await full.expectStable(undefined, { ms: 500 }); // the switch fades in over 220 ms
        expectFooter(await full.screen());
        await full.expectFocused("composer-input");
      });
      await full.quit();
      const second = await ready(t, { zen: false });
      await t.step("a restart without flags is still Zen", async () => {
        await second.waitId("transcript-model");
        await second.expectStable(undefined, { ms: 500 });
        expect(!idsOf(second).some((id) => FULL_CHROME.test(id)), "Full chrome after the restart");
        expectFooter(await second.screen());
      });
      await t.step("/ui turns it back into Full", async () => {
        await slash(second, "/ui");
        await second.waitFor(() => idsOf(second).some((id) => FULL_CHROME.test(id)), {
          timeoutMs: 20000,
        });
        await second.expectFocused("composer-input");
      });
      await second.quit();
      const third = await ready(t, { zen: false });
      await t.step("and Full is what the next start shows", async () => {
        await third.expectStable(undefined, { ms: 500 });
        expect(
          idsOf(third).some((id) => FULL_CHROME.test(id)),
          "Zen after the restart",
        );
      });
    },
  },
];
