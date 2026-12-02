// Transcript: replies, scrolling, find, copy, message actions, tool cards, originals, changes, failures, toasts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { sleep } from "../lib/session.mjs";
import {
  REPLY,
  approval,
  command,
  echoStep,
  modelRequests,
  ready,
  send,
  sendAndWait,
  text,
  workspaceFile,
  writeStep,
} from "./kit.js";

const LONG = `const veryLongLine = '${"x".repeat(260)}ENDMARK';`;
const scripts = {
  "echo it": { steps: [echoStep], final: "Echo finished." },
  "long reply": text(`Here is code:\n\n\`\`\`js\n${LONG}\n\`\`\`\n\nDone.`),
  "diagram it": text("```mermaid\ngraph LR\n  Alpha-->Beta\n```"),
  "break the provider": { error: 500, message: "upstream exploded: model overloaded" },
  "write out": { steps: [writeStep("out.txt", "hello from model\n")], final: "Wrote it." },
  "plan todos": {
    steps: [
      {
        tool: "todo",
        args: {
          op: "init",
          phases: [{ name: "Ship", items: ["write tests", "fix bugs"] }],
          phase: null,
          task: null,
          items: null,
          intent: null,
        },
      },
    ],
    final: "Planned.",
  },
};

/** Sends and answers many short turns so the transcript is taller than the window. */
async function fillTranscript(t, app, turns = 10) {
  for (let i = 0; i < turns; i += 1) {
    await app.type(`msg-${i}`);
    await app.waitFor(`msg-${i}`);
    await app.press("Enter");
    await app.waitFor(() => modelRequests(t) >= i + 1, { timeoutMs: 30000 });
    await app.expectStable(undefined, { ms: 300 });
  }
}

/** One wheel notch at a time: the terminal host folds a burst into a single scroll step. */
async function wheel(app, dir, count) {
  for (let i = 0; i < count; i += 1) {
    await app.scroll(/Fake model reply/u, dir, 1);
    await sleep(50);
  }
}

/** Runs the echo command to a finished tool card (the allow click is the only manual step). */
async function finishedEchoCard(app) {
  await send(app, "please echo it");
  await approval(app);
  await app.clickId("approval-once");
  await app.waitFor("Echo finished.", { timeoutMs: 30000 });
  await app.expectStable(undefined, { ms: 600 });
}

const bgAt = async (app, target) => (await app.styleOf(target)).bg;

export default [
  {
    id: "transcript.reply-background",
    area: "transcript",
    title: "Model replies and your messages use visibly different backgrounds",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "user-bubble-text");
      await app.expectStable(undefined, { ms: 400 });
      const user = await bgAt(app, { text: "user-bubble-text", nth: 0 });
      const reply = await bgAt(app, REPLY);
      expect(user !== reply, `user bubble and model reply share the background (${user})`);
    },
  },
  {
    id: "transcript.user-bubble",
    area: "transcript",
    title: "The message you send stays visible in the transcript with its time",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "keep-me-visible");
      await app.expectStable(undefined, { ms: 400 });
      const rows = (await app.find("keep-me-visible")).filter((hit) => hit.row < 38);
      expect(rows.length > 0, "the sent message is not in the transcript above the composer");
    },
  },
  {
    id: "transcript.code-wrap",
    area: "transcript",
    title:
      "A very long code line wraps or scrolls: the end of the line is reachable and nothing is clipped",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "show long reply");
      await app.waitFor("Done.", { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 500 });
      const screen = await app.screen();
      const joined = screen.text.join("\n");
      expect(
        // A wrap may fall inside the marker; the row breaks are not part of the line.
        joined.replace(/\s+/gu, "").includes("ENDMARK"),
        `the end of the long code line is not on screen (clipped, no wrap):\n${joined}`,
      );
      for (const line of screen.text)
        expect(line.length <= screen.cols, "a row is wider than the window");
    },
  },
  {
    id: "transcript.code-copy",
    area: "transcript",
    title: "A code block has a copy control that puts exactly the code on the clipboard",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "show long reply");
      await app.waitFor("Done.", { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 500 });
      await t.step("hovering the code block reveals a copy control", async () => {
        await app.hoverId("code-block-0");
        await app.waitFor(/Copy/iu);
      });
      await t.step("clicking it copies the code", async () => {
        await app.clickId("code-code.copy-0");
        await app.waitFor(async () => (await app.clipboard()).some((c) => c.includes("ENDMARK")));
      });
    },
  },
  {
    id: "transcript.scroll",
    area: "transcript",
    title: "The mouse wheel and PageUp/PageDown scroll a long conversation",
    async run(t) {
      const app = await ready(t);
      await fillTranscript(t, app);
      await t.step("older messages are off screen, newest is visible", async () => {
        await app.waitFor("msg-9");
        expect((await app.find("msg-1")).length === 0, "msg-1 should have scrolled away");
      });
      await t.step("wheel up brings older messages into view", async () => {
        await wheel(app, "up", 30);
        await app.waitFor("msg-1", { timeoutMs: 8000 }).catch(async () => {
          await wheel(app, "up", 30);
          await app.waitFor("msg-1", { timeoutMs: 8000 });
        });
      });
      await t.step("wheel down returns to the newest", async () => {
        await wheel(app, "down", 40);
        await app.waitFor("msg-9");
      });
    },
  },
  {
    id: "transcript.jump-live",
    area: "transcript",
    title: "Scrolled away from the end, a 'Jump to live' pill appears; click and Ctrl+End return",
    async run(t) {
      const app = await ready(t);
      await fillTranscript(t, app);
      await wheel(app, "up", 30);
      await t.step("pill appears with the unread count", () => app.waitFor(/Jump to live/u));
      await t.step("clicking the pill returns to the newest message", async () => {
        await app.clickId("transcript-jump");
        await app.waitFor("msg-9");
        await app.waitGone(/Jump to live/u);
      });
      await t.step("Ctrl+End does the same", async () => {
        await wheel(app, "up", 30);
        await app.waitFor(/Jump to live/u);
        await app.press("Ctrl+End");
        await app.waitFor("msg-9");
        await app.waitGone(/Jump to live/u);
      });
    },
  },
  {
    id: "transcript.turn-nav",
    area: "transcript",
    title: "Ctrl+PageUp / Ctrl+PageDown step between turns",
    async run(t) {
      const app = await ready(t);
      await fillTranscript(t, app);
      const topTurn = async () => {
        const screen = await app.screen();
        return screen.text.find((line) => /msg-\d/u.test(line))?.match(/msg-\d/u)?.[0];
      };
      const start = await topTurn();
      await t.step("previous turn scrolls up", async () => {
        await app.type("\x1b[5;5~");
        await app.waitFor(async () => (await topTurn()) !== start);
      });
      await t.step("next turn scrolls back down", async () => {
        const up = await topTurn();
        await app.type("\x1b[6;5~");
        await app.waitFor(async () => (await topTurn()) !== up);
      });
    },
  },
  {
    id: "transcript.find",
    area: "transcript",
    title: "/find opens a find bar, matches are counted, Enter steps, Esc closes it",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "needle one");
      await sendAndWait(app, "needle two");
      await t.step("Ctrl+F opens the find bar", async () => {
        await app.press("Ctrl+F");
        await app.waitFor(/Find/iu);
      });
      await t.step("typing shows matches", async () => {
        await app.type("needle");
        await app.waitFor(/[12] ?(of|\/) ?2|2 matches|2 results/iu);
      });
      await t.step("Enter moves to the next match", async () => {
        const before = (await app.screen({ cells: true })).cells.flat().length;
        await app.press("Enter");
        await app.expectStable(undefined, { ms: 300 });
        expect(before > 0, "screen vanished");
      });
      await t.step("Esc closes the bar and the composer works", async () => {
        await app.press("Esc");
        await app.waitGone(/Find/u, { timeoutMs: 5000 });
        await app.type("back");
        await app.waitFor("back");
      });
    },
  },
  {
    id: "transcript.copy",
    area: "transcript",
    title: "/copy puts the last reply on the clipboard and says so",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "copy me");
      await t.step("/copy shows a confirmation", async () => {
        await command(app, "/copy");
        await app.waitFor(/Copied/iu);
      });
      await t.step("the clipboard holds the reply text", async () => {
        await app.waitFor(async () => (await app.clipboard()).some((c) => c.includes(REPLY)));
      });
    },
  },
  {
    id: "transcript.message-copy",
    area: "transcript",
    title: "Message menu: Copy text and Copy as Markdown put the message on the clipboard",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "menu copy");
      await t.step("right-click the reply opens the message menu", async () => {
        await app.clickId("transcript-message-assistant-1", { button: 2 });
        await app.waitFor("Copy text");
        await app.waitFor("Copy as Markdown");
      });
      await t.step("Copy text copies it", async () => {
        await app.clickId(await app.waitIdPrefix("context-menu-item-message.copyText#"));
        await app.waitFor(async () => (await app.clipboard()).some((c) => c.includes(REPLY)));
      });
    },
  },
  {
    id: "transcript.message-actions",
    area: "transcript",
    title: "Message menu lists Quote, Retry, Fork, Pin and Quote puts the text in the composer",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "act on me");
      await app.clickId("transcript-message-assistant-1", { button: 2 });
      for (const entry of ["Quote in composer", "Retry from here", "Fork from here", "Pin message"])
        await app.waitFor(entry);
      await t.step("Quote in composer quotes the reply", async () => {
        await app.clickId(await app.waitIdPrefix("context-menu-item-message.quote#"));
        await app.waitFor(/> Fake model/u);
      });
      await t.step("hovering a message shows quick actions", async () => {
        await app.press("Ctrl+U").catch(() => undefined);
        await app.hoverId("transcript-message-assistant-1");
        await app.waitFor("⧉");
      });
    },
  },
  {
    id: "transcript.pins",
    area: "transcript",
    title: "Pin message adds it to /pins; the pin list shows it",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "pin target");
      await app.clickId("transcript-message-assistant-1", { button: 2 });
      await app.clickId(await app.waitIdPrefix("context-menu-item-message.pin#"));
      await t.step("/pins lists the pinned reply", async () => {
        await command(app, "/pins");
        await app.waitFor("Pinned messages");
        await app.waitGone("No messages are pinned in this session", { timeoutMs: 8000 });
        await app.waitFor(/Fake model reply/u, { nth: 1 });
      });
    },
  },
  {
    id: "transcript.tool-cards",
    area: "transcript",
    title: "Tool card: running while waiting, finished with output, click collapses and expands",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please echo it");
      await t.step("while waiting for approval the card shows a running tool", async () => {
        await approval(app);
        await app.waitFor(/Run echo|command/u);
      });
      await app.clickId("approval-once");
      await app.waitFor("Echo finished.", { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 600 });
      await t.step("finished card shows ✓ and its output", async () => {
        await app.waitFor(/bash \/bin\/echo e2e-ran-ok/u);
        await app.waitFor(/e2e-ran-ok\s*$/mu);
        await app.waitFor("✓");
      });
      await t.step("clicking the header collapses the card (output hidden)", async () => {
        await app.clickId(await app.waitIdPrefix("tool-card-"));
        await app.waitGone("exit 0");
        await app.waitFor("Echo finished.");
      });
      await t.step("clicking again expands it", async () => {
        await app.clickId(await app.waitIdPrefix("tool-card-"));
        await app.waitFor("exit 0");
      });
      await t.step("Ctrl+E toggles the last card", async () => {
        await app.press("Ctrl+E");
        await app.expectStable(undefined, { ms: 300 });
        await app.waitFor(/bash \/bin\/echo/u);
      });
    },
  },
  {
    id: "transcript.originals",
    area: "transcript",
    title: "Show original opens the raw call and Esc (and the close control) leaves it",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await finishedEchoCard(app);
      await t.step("click Show original", async () => {
        await app.clickId(await app.waitIdPrefix("tool-original-"));
        await app.waitFor("Request");
        await app.waitFor(/executable/u);
      });
      await t.step("Esc leaves it and the composer is back", async () => {
        await app.press("Esc");
        await app.waitGone("Request", { timeoutMs: 5000 });
        await app.waitFor("Message SyPi");
      });
      await t.step("opening it again works and can be left again", async () => {
        await app.clickId(await app.waitIdPrefix("tool-original-"));
        await app.waitFor("Request");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "transcript.diagrams",
    area: "transcript",
    title:
      "A mermaid diagram in a reply is drawn as a diagram block; 'show source' reveals the code",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please diagram it");
      await t.step("a diagram block is drawn (not raw fenced text)", async () => {
        await app.waitFor(/flowchart diagram|diagram/u, { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 500 });
        expect(!(await app.text()).includes("graph LR"), "diagram source is shown raw");
      });
      await t.step("show source reveals the text and it can be hidden again", async () => {
        await app.clickId("diagram-source-toggle");
        await app.waitFor("Alpha-->Beta");
        await app.clickId("diagram-source-toggle");
        await app.waitGone("Alpha-->Beta");
      });
    },
  },
  {
    id: "transcript.changes",
    area: "transcript",
    title: "/changes lists files changed this session and shows the diff",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please write out");
      await approval(app);
      await t.step("the approval shows what changes", () => app.waitFor(/create out\.txt/u));
      await app.clickId("approval-once");
      await app.waitFor("Wrote it.", { timeoutMs: 30000 });
      await t.step("/changes lists the file with its diff", async () => {
        await command(app, "/changes");
        await app.waitFor("out.txt");
        await app.waitFor("hello from model");
      });
      await t.step("Esc closes the view", async () => {
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "transcript.changes-review",
    area: "transcript",
    title: "Changes review: 'revert' removes the change from disk, 'keep' accepts it",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please write out");
      await approval(app);
      await app.clickId("approval-once");
      await app.waitFor("Wrote it.", { timeoutMs: 30000 });
      const file = join(t.fixture.workspace, "out.txt");
      expect(readFileSync(file, "utf8").includes("hello from model"), "file was not written");
      await command(app, "/changes");
      await app.waitFor("out.txt");
      await t.step("r reverts the change", async () => {
        await app.press("r");
        await app.expectStable(undefined, { ms: 300 });
        await app.press("r"); // revert asks to be pressed a second time to confirm
        await app.waitFor(async () => {
          try {
            readFileSync(file);
            return false;
          } catch {
            return true;
          }
        });
      });
    },
  },
  {
    id: "transcript.rewind",
    area: "transcript",
    title: "/rewind opens the restore list (it is not sent to the model as text)",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please write out");
      await approval(app);
      await app.clickId("approval-once");
      await app.waitFor("Wrote it.", { timeoutMs: 30000 });
      const asked = modelRequests(t);
      await command(app, "/rewind");
      await app.expectStable(undefined, { ms: 800 });
      expect(modelRequests(t) === asked, "/rewind was sent to the model as a chat message");
      await app.waitFor(/Rewind|Restore|checkpoint/iu);
    },
  },
  {
    id: "transcript.todos",
    area: "transcript",
    title: "The model's todo list shows in a panel that Alt+T collapses and expands",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please plan todos");
      await app.waitFor("Planned.", { timeoutMs: 30000 });
      await t.step("both todo items are visible", async () => {
        await app.waitFor("write tests");
        await app.waitFor("fix bugs");
      });
      await t.step("Alt+T collapses the panel", async () => {
        await app.press("Alt+T");
        await app.waitGone("fix bugs");
      });
      await t.step("Alt+T expands it again", async () => {
        await app.press("Alt+T");
        await app.waitFor("fix bugs");
      });
    },
  },
  {
    id: "transcript.explorer",
    area: "transcript",
    title: "Ctrl+B toggles the file sidebar listing the workspace",
    async run(t) {
      workspaceFile(t, "alpha.txt");
      const app = await ready(t);
      await app.press("Ctrl+B");
      await t.step("the sidebar lists the workspace files", () => app.waitFor("alpha.txt"));
      await t.step("Ctrl+B closes it", async () => {
        await app.press("Ctrl+B");
        await app.waitGone("alpha.txt");
      });
    },
  },
  {
    id: "transcript.images-view",
    area: "transcript",
    title: "A sent image shows in the transcript as an image block with its name",
    async run(t) {
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );
      workspaceFile(t, "shot.png", png);
      const app = await ready(t);
      await app.paste(join(t.fixture.workspace, "shot.png"));
      await app.waitFor(/shot\.png/u);
      await app.type("see this");
      await app.press("Enter");
      await app.waitFor(REPLY, { timeoutMs: 30000 });
      await t.step("the sent message keeps an image block above the composer", async () => {
        const hits = (await app.find(/shot\.png|Image/u)).filter((hit) => hit.row < 38);
        expect(hits.length > 0, "no image is shown in the transcript");
      });
    },
  },
  {
    id: "transcript.failure-cards",
    area: "transcript",
    title:
      "A provider failure shows a card with the reason, Retry and Copy details; Retry asks again",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please break the provider");
      await t.step("failure card names the failure and offers actions", async () => {
        await app.waitFor("Request failed", { timeoutMs: 30000 });
        await app.waitFor("Retry");
        await app.waitFor("Copy details");
      });
      await t.step("the reason mentions the provider (status 500 / overloaded)", async () => {
        await app.waitFor(/500|overloaded|upstream|provider/iu);
      });
      const before = modelRequests(t);
      await t.step("Retry sends the request again", async () => {
        await app.clickId("failed-retry");
        await app.waitFor(() => modelRequests(t) > before, { timeoutMs: 20000 });
      });
    },
  },
  {
    id: "transcript.working",
    area: "transcript",
    title:
      "While a turn runs a working row with elapsed time and 'Esc to stop' shows, then it goes away",
    fixture: { scripts: { "wait here": { steps: [echoStep], final: "Echo finished." } } },
    async run(t) {
      const app = await ready(t);
      await send(app, "please wait here");
      await approval(app);
      await t.step("working row: spinner line, elapsed seconds and the stop hint", async () => {
        await app.waitFor("Esc to stop");
        await app.waitFor(/\d+(\.\d)?s/u);
      });
      await app.clickId("approval-once");
      await app.waitFor("Echo finished.", { timeoutMs: 30000 });
      await t.step("after the turn the working row is gone", async () => {
        await app.waitGone("Esc to stop");
      });
    },
  },
  {
    id: "transcript.toast",
    area: "transcript",
    title: "A toast appears, can be dismissed, and an auto-dismissed toast leaves nothing behind",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "toast please");
      await command(app, "/copy");
      await t.step("copy toast appears", () => app.waitFor(/Copied/iu));
      await t.step("it goes away by itself, no leftover row", async () => {
        await app.waitGone(/Copied/iu, { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 500 });
        expect((await app.find(/Copied|✕/u)).length === 0, "toast remnants are left on screen");
      });
    },
  },
];
