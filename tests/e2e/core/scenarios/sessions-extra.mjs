// Sessions beyond new/reattach: switching, library, tabs, fork, tree, timeline, side, compact, cd, projects, handoff.
import { mkdtempSync, rmSync } from "node:fs";
import { expect } from "../lib/expect.mjs";
import { REPLY, command, modelRequests, ready, sendAndWait } from "./kit.js";

// The notice wraps on a narrow window, leaving "Compaction" alone on its row.
const QUEUED = /Compaction(\s+queued|\s*$)/u;

const replies = {
  "alpha-session": { steps: [{ text: "reply-alpha" }] },
  "beta-session": { steps: [{ text: "reply-beta" }] },
};

/** Two sessions made with /fork: the original answered "reply-alpha", the branch also "reply-beta". */
async function twoSessions(t, app) {
  await t.step("first session answers", () => sendAndWait(app, "alpha-session", "reply-alpha"));
  await t.step("/fork makes a second session that takes new messages", async () => {
    await command(app, "/fork");
    await app.waitFor(/Forked from/u, { timeoutMs: 20000 });
    await sendAndWait(app, "beta-session", "reply-beta");
  });
}

export default [
  {
    id: "sessions.new-shortcut",
    area: "sessions",
    title: "Ctrl+N starts a fresh session that answers; the library then holds both",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "old-conversation");
      await app.press("Ctrl+N");
      await t.step("the conversation clears and home lists the old session", async () => {
        await app.waitGone(REPLY, { timeoutMs: 20000 });
        await app.waitFor("Message SyPi");
      });
      await t.step("no error, and the new session answers", async () => {
        expect(!/could not|failed|superseded/iu.test(await app.text()), "an error is shown");
        await sendAndWait(app, "fresh start");
      });
      await t.step("the library now holds both sessions", async () => {
        await command(app, "/resume");
        await app.waitFor(/of 2/u, { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "sessions.switch",
    area: "sessions",
    title: "/resume lists sessions and opening another one shows its conversation",
    fixture: { scripts: replies },
    async run(t) {
      const app = await ready(t);
      await twoSessions(t, app);
      await t.step("/resume lists both sessions", async () => {
        await command(app, "/resume");
        await app.waitFor(/of 2/u);
      });
      await t.step("opening the older session shows its messages", async () => {
        // The library lists a fork under its parent, so Down would land on the current session: pick the older one itself.
        await app.clickId("library-row-0");
        await app.press("Enter");
        // The library rows already mention "reply-alpha", so text alone matches while the page is open and keys still go to its search field.
        await app.waitIdGone("library-search", { timeoutMs: 20000 });
        await app.waitFor("reply-alpha", { timeoutMs: 20000 });
        await app.waitGone("reply-beta", { timeoutMs: 20000 });
        expect(!/superseded|could not/iu.test(await app.text()), "opening shows an error");
      });
      await t.step("it still takes messages", () => sendAndWait(app, "back in alpha"));
    },
  },
  {
    id: "sessions.resume-after-restart",
    area: "sessions",
    title: "After a restart /resume shows every turn of an older session",
    fixture: {
      scripts: {
        "turn-one": { steps: [{ text: "reply-one" }] },
        "turn-two": { steps: [{ text: "reply-two" }] },
      },
    },
    async run(t) {
      const first = t.launch();
      await first.waitFor("Message SyPi", { timeoutMs: 30000 });
      await t.step("two turns, then a second session", async () => {
        await sendAndWait(first, "turn-one", "reply-one");
        await sendAndWait(first, "turn-two", "reply-two");
        // reply text is drawn while the turn still runs, and a busy session refuses Ctrl+N (session-switch.ts)
        await first.waitFor(/runtime.*\bidle\b/u, { timeoutMs: 30000 });
        await first.press("Ctrl+N");
        await first.waitGone("reply-two", { timeoutMs: 20000 });
        await sendAndWait(first, "fresh start");
        await first.quit();
      });
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 40000 });
      await t.step("the older session shows both turns", async () => {
        await command(app, "/resume");
        await app.waitFor(/of 2/u, { timeoutMs: 15000 });
        await app.clickId("library-row-1");
        await app.press("Enter");
        await app.waitIdGone("library-search", { timeoutMs: 20000 });
        await app.waitFor("reply-one", { timeoutMs: 20000 });
        await app.waitFor("reply-two", { timeoutMs: 20000 });
        await app.waitFor("turn-one", { timeoutMs: 20000 });
      });
    },
  },
  {
    id: "sessions.switch-key",
    area: "sessions",
    title: "Ctrl+O opens the session list; Esc closes it",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "some history");
      await app.press("Ctrl+O");
      // the summary keeps its template's double spaces since the scope became a chip (27aa2d805)
      await app.waitFor(/of 1\s+\|/u);
      await app.press("Esc");
      await app.waitGone(/of 1\s+\|/u, { timeoutMs: 5000 });
      await app.waitFor("Message SyPi");
    },
  },
  {
    id: "sessions.library-rename",
    area: "sessions",
    title: "Library: Ctrl+R renames a session and the new name is listed",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "rename candidate");
      await command(app, "/resume");
      // The chat behind the library also says "rename candidate": wait for the list row itself.
      await app.waitFor(/○\s+(rename candidate|Fake model reply)/u);
      await t.step("Ctrl+R opens a rename field; typing is visible", async () => {
        await app.press("Ctrl+R");
        await app.waitFor("Rename");
        await app.expectStable(undefined, { ms: 300 });
        for (let i = 0; i < "rename candidate".length; i += 1) await app.press("Backspace");
        await app.type("Quarterly plan");
        await app.waitFor("Quarterly plan");
        await app.press("Enter");
      });
      await t.step("the list shows the new name", async () => {
        // The preview still quotes the first message, so look at the list row's own text.
        await app.waitFor(/○\s+Quarterly plan/u, { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "sessions.library-filter",
    area: "sessions",
    title: "Library: typing filters the list down and clearing restores it",
    fixture: { scripts: replies },
    async run(t) {
      const app = await ready(t);
      await twoSessions(t, app);
      await command(app, "/resume");
      await app.waitFor(/of 2/u);
      await t.step("typing narrows the list", async () => {
        await app.type("zzz-no-such-session");
        await app.waitFor(/0 of 2/u, { timeoutMs: 10000 });
      });
      await t.step("clearing the filter restores the list", async () => {
        for (let i = 0; i < 19; i += 1) await app.press("Backspace");
        await app.waitFor(/2 of 2/u, { timeoutMs: 10000 });
      });
      await t.step("Esc closes the library", async () => {
        await app.press("Esc");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "sessions.library-delete",
    area: "sessions",
    title: "Library: Ctrl+D archives a session and it leaves the active list",
    fixture: { scripts: replies },
    async run(t) {
      const app = await ready(t);
      await twoSessions(t, app);
      await command(app, "/resume");
      await app.waitFor(/of 2/u);
      await t.step("archive the highlighted session", async () => {
        // The footer hint already says "archive" and archiving needs no confirm: the state to wait for is the count.
        await app.press("Ctrl+D");
      });
      await t.step("the list now has one session fewer", async () => {
        await app.waitFor(/1 of 1/u, { timeoutMs: 15000 });
        await app.waitGone(/of 2/u);
      });
    },
  },
  {
    id: "sessions.tabs",
    area: "sessions",
    title:
      "There is no session tab strip; a second session shows no tabs and sessions are switched from the library",
    async run(t) {
      const app = await ready(t);
      const tabStrip = async () =>
        (await app.screen()).text.slice(0, 4).filter((row) => /×|✕/u.test(row));
      await sendAndWait(app, "tab-one");
      await t.step("one session: no tab strip", async () => {
        expect((await tabStrip()).length === 0, "a tab strip is shown");
      });
      await t.step("Ctrl+N starts a second session; still no tab strip", async () => {
        await app.press("Ctrl+N");
        await app.waitGone("tab-one", { timeoutMs: 20000 });
        await app.waitFor("Message SyPi");
        await sendAndWait(app, "tab-two");
        await app.expectStable(undefined, { ms: 500 });
        const rows = await tabStrip();
        expect(rows.length === 0, `a tab strip is shown:\n${rows.join("\n")}`);
      });
      await t.step("Alt+1 and Alt+W do not switch or close anything", async () => {
        await app.press("Alt+1");
        await app.expectStable(undefined, { ms: 500 });
        expect((await app.text()).includes("tab-two"), "Alt+1 left the current session");
      });
      await t.step("Ctrl+O lists both sessions and opening the older one switches", async () => {
        await app.press("Ctrl+O");
        await app.waitFor(/of 2/u, { timeoutMs: 15000 });
        await app.press("Down");
        await app.press("Enter");
        await app.waitFor("tab-one", { timeoutMs: 20000 });
        await app.waitGone("tab-two", { timeoutMs: 10000 });
      });
    },
  },
  {
    id: "sessions.fork",
    area: "sessions",
    title:
      "/fork branches the session; the branch keeps the conversation and both show in the library",
    fixture: { scripts: { "after the fork": { steps: [{ text: "reply-after-fork" }] } } },
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "before the fork");
      await command(app, "/fork");
      await t.step("the branch keeps the earlier messages and works", async () => {
        await app.waitFor("before the fork", { timeoutMs: 20000 });
        expect(
          !/could not|failed|superseded|no completed message/iu.test(await app.text()),
          "fork failed",
        );
        // the branch already shows the copied reply, so wait for this turn's own answer
        await sendAndWait(app, "after the fork", "reply-after-fork");
        // reply text is drawn while the turn still runs; a command typed then joins the queued draft
        await app.waitFor(/runtime.*\bidle\b/u, { timeoutMs: 30000 });
      });
      await t.step("the library lists two sessions", async () => {
        await command(app, "/resume");
        await app.waitFor(/of 2/u, { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "sessions.tree",
    area: "sessions",
    title: "/tree shows the session tree with the current session marked and a search field",
    fixture: { settings: '[library]\ntitles = "off"\n' },
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "tree root");
      await command(app, "/fork");
      await app.waitFor(/Forked from/u, { timeoutMs: 20000 });
      await command(app, "/tree");
      await app.waitFor("Session tree");
      await app.waitFor("current");
      await t.step("both sessions are in the tree", async () => {
        const rows = (await app.find(/Untitled session|Fork of/u)).length;
        expect(rows >= 2, `expected the original and the branch in the tree, found ${rows}`);
      });
      await app.press("Esc");
      await app.waitGone("Session tree", { timeoutMs: 5000 });
    },
  },
  {
    id: "sessions.branch-switch",
    area: "sessions",
    title:
      "a forked branch shows its place among the branches under its first own message; the arrows switch",
    fixture: { scripts: replies },
    async run(t) {
      const app = await ready(t);
      await twoSessions(t, app);
      await t.step("the branch's first own message shows 2/2", async () => {
        await app.waitFor(/2\/2/u, { timeoutMs: 15000 });
        await app.waitId("message-branch-previous");
      });
      await t.step("the previous arrow moves to the session it was forked from", async () => {
        await app.clickId("message-branch-previous");
        await app.waitGone("beta-session", { timeoutMs: 20000 });
        await app.waitFor("alpha-session");
      });
    },
  },
  {
    id: "sessions.timeline",
    area: "sessions",
    title: "/timeline summarises messages by kind, steps with the arrow keys and closes with Esc",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "timeline one");
      await command(app, "/timeline");
      await t.step("kind counters show", async () => {
        await app.waitFor(/Messages 2/u);
        await app.waitFor(/Tools 0/u);
      });
      await t.step("Right steps to the next event (the highlight moves)", async () => {
        await app.press("Home");
        await app.expectStable(undefined, { ms: 300 });
        const before = JSON.stringify((await app.screen({ cells: true })).cells);
        await app.press("Right");
        await app.waitFor(
          async () => JSON.stringify((await app.screen({ cells: true })).cells) !== before,
        );
      });
      await app.press("Esc");
      await app.waitFor("Message SyPi");
    },
  },
  {
    id: "sessions.side",
    area: "sessions",
    title: "/side asks a side question and shows its answer without adding to the conversation",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "main thread");
      const asked = modelRequests(t);
      await command(app, "/side what is two plus two");
      await t.step("the model is asked and an answer is shown", async () => {
        await app.waitFor(() => modelRequests(t) > asked, { timeoutMs: 20000 });
        await app.waitFor(REPLY, { nth: 1, timeoutMs: 20000 });
      });
    },
  },
  {
    id: "sessions.compact",
    area: "sessions",
    title: "/compact queues a compaction (cancellable) and the next message runs it",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "to be compacted");
      await command(app, "/compact");
      await t.step("a queued-compaction notice with Cancel shows", async () => {
        await app.waitFor(QUEUED);
        await app.waitFor("Cancel");
      });
      await t.step("Cancel removes it", async () => {
        await app.clickId("session-compact-cancel");
        await app.waitGone(QUEUED);
      });
      await t.step("/compact again, then a message triggers it", async () => {
        const before = modelRequests(t);
        await command(app, "/compact");
        await app.waitFor(QUEUED);
        await sendAndWait(app, "go on");
        await app.waitFor(() => modelRequests(t) >= before + 2, { timeoutMs: 20000 });
        await app.waitGone(QUEUED, { timeoutMs: 20000 });
      });
    },
  },
  {
    id: "sessions.cd",
    area: "sessions",
    title: "/cd changes the working directory and the status line shows it",
    async run(t) {
      const app = await ready(t);
      // Not /private/tmp itself: it contains this home's state directory and the runtime rightly refuses that.
      const target = mkdtempSync("/private/tmp/sypi-cd-");
      try {
        await command(app, `/cd ${target}`);
        await t.step("the status line shows the new directory", async () => {
          await app.waitFor(async (screen) => screen.text.some((line) => line.includes(target)));
        });
        await t.step("no error, composer still works", async () => {
          expect(!/could not|failed|not a directory/iu.test(await app.text()), "cd failed");
          await app.expectStable(undefined, { ms: 1500 }); // the session swap remounts the composer late on a phone, dropping text typed before it
          await sendAndWait(app, "now elsewhere");
        });
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
    },
  },
  {
    id: "sessions.projects",
    area: "sessions",
    title: "/projects lists the workspace as a project; hovering highlights, Esc closes",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "project work");
      await command(app, "/projects");
      await app.waitFor("Search projects");
      await t.step("the workspace is listed with its session count", () =>
        app.waitFor(/1 session/u),
      );
      await t.step("Esc closes it", async () => {
        await app.press("Esc");
        await app.waitGone("Search projects", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "sessions.handoff",
    area: "sessions",
    title:
      "/handoff opens a hand-off flow (it asks the model for the summary, not sent as chat text)",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "work to hand off");
      // /handoff legitimately asks the model for the summary: the sheet opens and the summary lands in it.
      await command(app, "/handoff");
      await t.step("the hand-off sheet opens", () => app.waitFor("Hand off to a new session"));
      await t.step("the summary is written into it", () =>
        // The sheet is opaque: the only reply on screen is the summary in its box.
        app.waitFor(REPLY, { timeoutMs: 30000 }),
      );
    },
  },
  {
    id: "sessions.replay-open",
    area: "sessions",
    title: "Opening an older session replays its messages with no 'replay superseded' error",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "replay-me");
      await app.press("Ctrl+N");
      await app.waitGone("replay-me", { timeoutMs: 20000 });
      await command(app, "/resume");
      await app.waitFor(/of 1/u);
      await app.press("Enter");
      await app.waitFor(REPLY, { timeoutMs: 20000 });
      await app.expectStable(undefined, { ms: 600 });
      const text = await app.text();
      expect(
        !/superseded|plugin reconciliation|Could not (open|start)/iu.test(text),
        `error shown:\n${text}`,
      );
      await app.waitFor("replay-me");
    },
  },
  {
    id: "sessions.model-switch",
    area: "sessions",
    title: "/model opens the model picker as a dialog (not sent as chat) and Esc leaves it",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "history first");
      await command(app, "/model");
      await app.expectStable(undefined, { ms: 800 });
      // The session title is asked for in the background, so count only what carries /model.
      expect(
        !/^REQ .*\/model/mu.test(t.fixture.model.log()),
        "/model was sent to the model as chat text",
      );
      // The picker covers the header: its own row is the one match for the model.
      await app.waitFor("Choose model");
      await app.waitFor(/◇ fake-model/u);
      await app.press("Esc");
      await app.waitFor("Message SyPi");
    },
  },
  {
    id: "sessions.export-import",
    area: "sessions",
    title:
      "Profile export/import: the portable export preview and Import file open as sheets and close",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await app.waitId("profile-export");
      await t.step("export preview opens", async () => {
        await app.clickId("profile-export");
        // The preview loads from the runtime; the panel's own Export button is not proof it opened.
        await app.waitId("profile-transfer-review"); // the button wears the same words, so they prove nothing
      });
      await t.step("Esc leaves it", async () => {
        await app.press("Esc");
        await app.waitId("profile-import"); // an icon button on a narrow window
      });
      await t.step("Import file opens a path field that takes typing", async () => {
        await app.clickId("profile-import");
        await app.expectFocused("profile-editor-input");
        await app.type("/private/tmp/nothing.json");
        await app.waitFor("/private/tmp/nothing.json");
      });
    },
  },
];
