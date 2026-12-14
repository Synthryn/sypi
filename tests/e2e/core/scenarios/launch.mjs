import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inkOf } from "../lib/expect.mjs";
import { DEFAULT_REPLY } from "../lib/fixture.mjs";
import { processesOf, sleep } from "../lib/session.mjs";
import { seedHistory } from "./kit.js";

/** Count of fake-model replies on screen. */
const replies = async (app) => (await app.text()).split(DEFAULT_REPLY).length - 1;
const turn = async (app, words) => {
  const before = await replies(app);
  await app.type(words);
  await app.press("Enter");
  await app.waitFor(words);
  await app.waitFor(async () => (await replies(app)) > before, { timeoutMs: 30000 });
};
/** The @ popup lists the window's own folder: its file, and never the other folder's. */
const listsOwn = async (app, own, other) => {
  await app.type("@only");
  await app.waitFor(`@only-in-${own}.txt`);
  await app.expectStable();
  expect(!(await app.text()).includes(`only-in-${other}.txt`), `${own} lists ${other}'s file`);
  await app.press("Escape");
  await app.waitGone(`@only-in-${own}.txt`);
  await app.press("Ctrl+U");
  await app.waitGone("@only");
};

export default [
  {
    id: "launch.composer",
    area: "launch",
    title: "Launches to the composer with a visible status line and mouse reporting on",
    async run(t) {
      const app = t.launch();
      await t.step("composer is on screen", () =>
        app.waitFor("Message SyPi", { timeoutMs: 30000 }),
      );
      await t.step("send button and hints are visible", async () => {
        await app.waitFor("Send");
        // A narrow window has no hint line: the Send button is the cue.
        if (app.size.cols >= 60) await app.waitFor(/Enter to send/u);
      });
      await t.step("status line shows the runtime is up", () => app.waitFor(/runtime/u));
      await t.step("app asked for SGR mouse reporting", async () => {
        const { mouse, cursor } = await app.screen();
        expect(mouse.includes("1006"), `SGR mouse (1006) not enabled: ${mouse}`);
        expect(
          mouse.includes("1003") || mouse.includes("1002"),
          `motion reporting not enabled: ${mouse}`,
        );
        expect(cursor.hidden === false, "no visible text cursor in the composer");
      });
      await t.step("screen has real content", async () => {
        expect(inkOf(await app.screen()) > 80, "screen is nearly blank");
      });
    },
  },
  {
    id: "launch.quit-ctrl-c",
    area: "launch",
    title:
      "Ctrl+C quits promptly and exits cleanly and leaves no stray process (only the detached runtime may stay)",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      const result = await t.step("Ctrl+C exits and leaves no orphans", () => app.quit());
      expect(result.ms < 12000, `quit took ${result.ms} ms`);
      if (result.runtimeLingers)
        t.note("the detached runtime outlived the client (by design: a relaunch reattaches)");
    },
  },
  {
    id: "launch.home",
    area: "launch",
    title:
      "Home is calm: the workspace on one quiet line, no stacked cards; a turn replaces it; /home and Alt+H bring it back",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await t.step("home shows the workspace on one line and nothing stacked", async () => {
        await app.waitFor(t.fixture.workspace);
        const text = await app.text();
        for (const card of ["Today", "Tip", "Quick actions"])
          expect(!text.includes(card), `the home still stacks a "${card}" card`);
      });
      await app.type("leave home");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      await t.step("the transcript replaces the dashboard", () => app.waitIdGone("home-info"));
      await t.step("/home brings the dashboard back", async () => {
        await app.type("/home");
        await app.waitFor("/home");
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Enter");
        await app.waitFor(t.fixture.workspace);
      });
      await t.step("Alt+H focuses it too", async () => {
        await app.press("Alt+H");
        await app.waitFor(t.fixture.workspace);
      });
    },
  },
  {
    id: "launch.hero",
    area: "launch",
    title:
      "A fresh launch shows the welcome (hero) and an empty state with hints, and no stray label",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 500 });
      const text = await app.text();
      await t.step("hero and hints", () => {
        expect(text.includes("SyPi"), "no SyPi mark");
        // A narrow window drops the composer hints.
        expect(
          app.size.cols < 60 || (/Enter to send/u.test(text) && /Shift\+Enter/u.test(text)),
          "no composer hints",
        );
      });
      await t.step("no stray 'Image' label above the composer", () => {
        expect(
          !text.split("\n").some((line) => /^\s*Image\s*$/u.test(line)),
          "stray 'Image' label",
        );
      });
    },
  },
  {
    id: "launch.second-client",
    area: "launch",
    title: "A second client attaches to the running runtime and shows the same conversation",
    async run(t) {
      const first = t.launch();
      await first.waitFor("Message SyPi", { timeoutMs: 30000 });
      await first.type("shared turn");
      await first.press("Enter");
      await first.waitFor("Fake model reply.", { timeoutMs: 30000 });
      const second = t.launch();
      await t.step("the second client reaches the composer", () =>
        second.waitFor("Message SyPi", { timeoutMs: 40000 }),
      );
      await t.step("both still respond", async () => {
        await second.type("from two");
        await second.waitFor("from two");
        await first.type("from one");
        await first.waitFor("from one");
      });
    },
  },
  {
    id: "launch.two-folders",
    area: "launch",
    title:
      "Windows in two folders share one runtime: each lists its own folder's files and both answer turns",
    timeoutMs: 120000,
    async run(t) {
      const folder = (name) => {
        const dir = join(t.fixture.root, name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `only-in-${name}.txt`), "x\n");
        return dir;
      };
      const [a, b] = [folder("A"), folder("B")];
      const first = t.launch({ workspace: a });
      await first.waitFor("Message SyPi", { timeoutMs: 30000 });
      await turn(first, "turn in A");
      const runtimes = async () =>
        (await processesOf(t.fixture.root, 0)).filter(({ command }) =>
          command.includes("/packages/runtime/src/main.js"),
        );
      const before = (await runtimes()).map(({ pid }) => pid);
      const second = t.launch({ workspace: b });
      await t.step("the window in B reaches the composer", () =>
        second.waitFor("Message SyPi", { timeoutMs: 40000 }),
      );
      await t.step("B lists B's files and A still lists A's", async () => {
        await listsOwn(second, "B", "A");
        await listsOwn(first, "A", "B");
      });
      await t.step("both windows answer a turn", async () => {
        await turn(second, "turn in B");
        await turn(first, "again in A");
      });
      await t.step("B attached to A's runtime instead of starting or replacing one", async () => {
        const after = (await runtimes()).map(({ pid }) => pid);
        expect(before.length === 1, `runtimes serving A: ${before.join(",") || "none"}`);
        expect(
          JSON.stringify(after) === JSON.stringify(before),
          `runtime processes changed: ${before.join(",")} -> ${after.join(",")}`,
        );
      });
    },
  },
  {
    id: "launch.plugin-notices",
    area: "launch",
    title:
      "A home with history is offered the moved packages (Review stats / Review panes / Dismiss), a fresh home is not; Review opens the extension review",
    async run(t) {
      await t.step("a fresh home gets no notice", async () => {
        const fresh = t.launch();
        await fresh.waitFor("Message SyPi", { timeoutMs: 30000 });
        await fresh.expectStable(undefined, { ms: 2500 });
        expect(!/Review stats|packages/u.test(await fresh.text()), "a fresh home shows the notice");
        await fresh.quit();
      });
      await t.step("one turn later, the next launch offers them", () => seedHistory(t));
      const first = t.launch();
      await first.waitFor("Message SyPi", { timeoutMs: 40000 });
      await t.step("with library history the notice has its actions", async () => {
        await first.waitFor(/packages/u, { timeoutMs: 20000 });
        await first.waitFor("Review stats");
        await first.waitFor("Review panes");
        await first.waitFor("Dismiss");
      });
      await t.step("Review stats opens the extension review", async () => {
        await first.clickId("toast-action-extensions.upgrade.review-stats");
        await first.waitFor(/Plugins|stats/u, { timeoutMs: 15000 });
        await first.press("Esc");
        await first.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "launch.notice-dismiss",
    area: "launch",
    title:
      "A mouse click on Dismiss removes the packages notice and it stays gone after a relaunch",
    async run(t) {
      await t.step("make some history", () => seedHistory(t));
      const first = t.launch();
      await first.waitFor("Message SyPi", { timeoutMs: 40000 });
      await t.step("Dismiss removes it", async () => {
        await first.waitFor("Dismiss", { timeoutMs: 20000 });
        await first.clickId("toast-action-extensions.upgrade.dismiss");
        await first.waitGone("Dismiss", { timeoutMs: 10000 });
      });
      await first.quit();
      const second = t.launch();
      await second.waitFor("Message SyPi", { timeoutMs: 40000 });
      await t.step("it does not come back after relaunch", async () => {
        await second.expectStable(undefined, { ms: 2500 });
        expect(!(await second.text()).includes("Review stats"), "the notice came back");
      });
    },
  },
  {
    id: "launch.tour",
    area: "launch",
    title: "/tour starts the guided tour; Next advances it; Esc leaves it",
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.type("/tour");
      await app.waitFor("/tour");
      await app.expectStable(undefined, { ms: 300 });
      await app.press("Enter");
      await t.step("tour overlay with a Next button", () =>
        app.waitFor("Next", { timeoutMs: 15000 }),
      );
      await t.step("Next shows another step", async () => {
        const before = await app.text();
        await app.clickId("tour-next");
        await app.waitFor(async () => (await app.text()) !== before);
      });
      await t.step("Esc leaves the tour", async () => {
        await app.press("Esc");
        await app.waitGone("Next", { timeoutMs: 10000 });
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "launch.cli-args",
    area: "launch",
    title:
      "CLI flags: --workspace is shown, --print prints the reply and exits, a bad flag is refused",
    async run(t) {
      await t.step("--workspace shows in the status line", async () => {
        const app = t.launch();
        await app.waitFor("Message SyPi", { timeoutMs: 30000 });
        await app.waitFor(t.fixture.workspace);
        await app.quit();
      });
      await t.step("--print answers on stdout and exits by itself", async () => {
        const app = t.launch({ args: ["--print", "say", "something"] });
        await app.waitFor("Fake model reply.", { timeoutMs: 40000 });
        for (let i = 0; i < 100 && !app.exited; i += 1) await sleep(100);
        expect(app.exited, "headless --print did not exit");
        expect(app.exited.code === 0, `headless exit code ${app.exited.code}`);
      });
      await t.step("a malformed flag is named and exits non-zero", async () => {
        const app = t.launch({ args: ["--print", "--bogus-flag"] });
        await app.waitFor(/unknown flag "--bogus-flag"/u, { timeoutMs: 20000 });
        for (let i = 0; i < 100 && !app.exited; i += 1) await sleep(100);
        expect(app.exited && app.exited.code !== 0, "a bad flag did not fail");
      });
    },
  },
];
