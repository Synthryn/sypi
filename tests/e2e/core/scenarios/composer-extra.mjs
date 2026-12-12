// Composer behaviours beyond the first batch (composer.mjs): mentions, history, paste menu, queue, stop, edit, focus.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, highlightedRows } from "../lib/expect.mjs";
import {
  REPLY,
  command,
  composerRow,
  expectCursorAfter,
  modelRequests,
  readStep,
  ready,
  send,
  sendAndWait,
  workspaceFile,
} from "./kit.js";

const spin = { "spin forever": { steps: [readStep], loop: true } };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** A turn that is running (held on a file approval) with the composer free for typing. */
async function startRunning(app) {
  await send(app, "please spin forever");
  await app.waitFor("Stop", { timeoutMs: 30000 });
  await app.waitFor(/Allow once/u, { timeoutMs: 30000 });
}

/** A narrow window folds the queue to its count: open it so its rows can be read (once per queue). */
const expandQueue = async (app) => {
  if (app.size.cols < 60) await app.clickId("queue-toggle");
};

export default [
  {
    id: "composer.mention-empty",
    area: "composer",
    title: "@ with no matching file says so, and typing on or Esc takes the row away",
    async run(t) {
      const app = await ready(t);
      await t.step("a bare @ in an empty workspace shows the empty row", async () => {
        await app.type("@");
        await app.waitFor("No matching files");
      });
      await t.step("Esc closes it and keeps the typed text", async () => {
        await app.press("Escape");
        await app.waitGone("No matching files");
        await app.waitFor("@");
      });
    },
  },
  {
    id: "composer.mention-cursor",
    area: "composer",
    title:
      "@ mention: Enter inserts the file and the cursor lands after the filename and its trailing space",
    async run(t) {
      workspaceFile(t, "alpha.txt");
      workspaceFile(t, "beta.md");
      const app = await ready(t);
      await app.type("see @alp");
      await t.step("popup lists the matching file", () => app.waitFor("@alpha.txt"));
      await t.step("Enter inserts it", async () => {
        await app.press("Enter");
        await app.waitFor(/see @alpha\.txt/u);
        await app.waitGone("@beta.md");
      });
      await t.step(
        "cursor is after the filename and its trailing space (typing continues there)",
        async () => {
          await app.expectStable(undefined, { ms: 300 });
          await expectCursorAfter(app, /@alpha\.txt/u, "after inserting a mention", 1);
          await app.type("!");
          await app.waitFor("@alpha.txt !");
        },
      );
    },
  },
  {
    id: "composer.mention-reopen",
    area: "composer",
    title: "A second @ in the same message opens the file popup again",
    async run(t) {
      workspaceFile(t, "alpha.txt");
      workspaceFile(t, "beta.md");
      const app = await ready(t);
      await app.type("see @alp");
      await app.waitFor("╭");
      await app.press("Enter");
      await app.waitFor(/see @alpha\.txt/u);
      await t.step("typing a second @ reopens the popup with the files", async () => {
        await app.type(" and @");
        await app.waitFor("@beta.md");
        await app.waitFor("@alpha.txt", { nth: 1 }).catch(() => undefined);
      });
      await t.step("Esc closes the popup but keeps the text", async () => {
        await app.press("Esc");
        await app.waitGone("@beta.md");
        await app.waitFor("and @");
      });
    },
  },
  {
    id: "composer.mention-click",
    area: "composer",
    title: "@ mention popup: hovering highlights a row, clicking inserts it and the cursor follows",
    async run(t) {
      workspaceFile(t, "alpha.txt");
      workspaceFile(t, "beta.md");
      const app = await ready(t);
      await app.type("open @");
      await app.waitFor("@beta.md");
      await t.step("hovering a file highlights that row (and only that row)", async () => {
        await app.hoverId("completion-item-beta.md");
        await app.waitFor(async () => {
          const screen = await app.screen({ cells: true });
          const [top] = await app.find("╭");
          const [bottom] = await app.find({ text: "╰", last: true });
          const [beta] = await app.find("@beta.md");
          const [corner] = await app.find("╮");
          // A frame read mid-paint (the hero animation floods the output) lacks the popup: look again.
          if (!top || !bottom || !beta || !corner) return false;
          const rows = highlightedRows(screen, {
            top: top.row + 1,
            bottom: bottom.row,
            left: top.col + 1,
            right: corner.col,
          });
          return rows.length === 1 && rows[0] === beta.row;
        });
      });
      await t.step("clicking inserts it and the cursor is after it", async () => {
        await app.clickId("completion-item-beta.md");
        await app.waitFor(/open @beta\.md/u);
        await app.waitGone("@alpha.txt");
        await app.expectStable(undefined, { ms: 300 });
        await expectCursorAfter(app, /@beta\.md/u, "after clicking a mention", 1);
      });
    },
  },
  {
    id: "composer.history-up",
    area: "composer",
    title: "Up recalls earlier messages (not the slash menu), Down comes back to the draft",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "first-history");
      await sendAndWait(app, "second-history");
      await app.expectStable(undefined, { ms: 400 });
      await t.step("Up shows the newest message in the composer, no menu", async () => {
        await app.press("Up");
        await app.waitFor(async (screen) => {
          return composerRow(screen)?.includes("second-history");
        });
        expect((await app.find("╭")).length === 0, "a menu opened on Up");
        expect((await app.find("/new")).length === 0, "the slash menu opened on Up");
      });
      await t.step("a second Up goes one message further back", async () => {
        await app.press("Up");
        await app.waitFor(async (screen) => {
          return composerRow(screen)?.includes("first-history");
        });
      });
      await t.step("Down twice returns to the empty composer", async () => {
        await app.press("Down", "Down");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "composer.history-search",
    area: "composer",
    title: "Ctrl+R opens a prompt history search that finds and inserts an old prompt",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "needle-alpha prompt");
      await sendAndWait(app, "something else entirely");
      const before = (await app.find("needle-alpha")).length;
      await t.step("Ctrl+R opens a search listing the old prompt", async () => {
        await app.press("Ctrl+R");
        await app.expectFocused("history-search");
        await app.type("needle");
        await app.waitFor(async () => (await app.find("needle-alpha")).length > before);
      });
      await t.step("Enter puts it in the composer", async () => {
        await app.press("Enter");
        await app.waitFor((screen) => composerRow(screen)?.includes("needle-alpha prompt"));
      });
    },
  },
  {
    id: "composer.plus-button",
    area: "composer",
    title: "Clicking the + button opens an attach menu that can be left again",
    async run(t) {
      const app = await ready(t);
      const before = (await app.screen()).text.join("\n");
      await t.step("click +", async () => {
        await app.clickId("composer-plus");
      });
      let choice;
      await t.step("an attach choice opens", async () => {
        await app.waitFor(async (screen) => screen.text.join("\n") !== before);
        await app.expectStable(undefined, { ms: 300 });
        const after = (await app.screen()).text.filter((line) => !before.includes(line));
        choice = after.find((line) => /attach|file|image|photo|upload|browse|add/iu.test(line));
        expect(
          choice !== undefined,
          `the + button shows no attach choice. New rows:\n${after.join("\n")}`,
        );
      });
      await t.step("Esc leaves it and the composer still takes text", async () => {
        await app.press("Esc");
        // Esc is a lone ESC byte: a key sent before it lands reads as Alt+key.
        await app.waitGone(choice.trim());
        await app.type("still typing");
        await app.waitFor("still typing");
      });
    },
  },
  {
    id: "composer.images",
    area: "composer",
    title: "Pasting an image path attaches it as a chip that survives sending",
    async run(t) {
      writeFileSync(join(t.fixture.workspace, "pic.png"), PNG);
      const app = await ready(t);
      await app.paste(join(t.fixture.workspace, "pic.png"));
      await t.step("an image chip with the file name is in the composer", () =>
        app.waitFor(/pic\.png/u),
      );
      await t.step("sending keeps the attachment on the message", async () => {
        await app.type("what is this");
        await app.press("Enter");
        await app.waitFor(REPLY, { timeoutMs: 30000 });
        await app.waitFor(/pic\.png|Image/u);
      });
    },
  },
  {
    id: "composer.editing-keys",
    area: "composer",
    title: "Cursor keys, Home/End, word delete and multiline cursor movement edit the draft",
    async run(t) {
      const app = await ready(t);
      const draft = async () => composerRow(await app.screen()) ?? "";
      await app.type("hello world");
      await app.waitFor("hello world");
      await t.step("Left moves the cursor: typed text lands inside the word", async () => {
        await app.press("Left", "Left");
        await app.type("X");
        await app.waitFor("hello worXld");
      });
      await t.step("Home / End jump to the line ends", async () => {
        await app.press("Home");
        await app.type(">");
        await app.waitFor(">hello worXld");
        await app.press("End");
        await app.type("<");
        await app.waitFor(">hello worXld<");
      });
      await t.step("Ctrl+W deletes the word before the cursor", async () => {
        await app.press("Ctrl+W");
        await app.waitFor(async () => !(await draft()).includes("worXld<"));
        expect((await draft()).includes(">hello"), "Ctrl+W deleted more than a word");
      });
      await t.step("Up/Down move between lines of a multiline draft", async () => {
        await app.press("Ctrl+U").catch(() => undefined);
        await app.type("one");
        await app.press("Shift+Enter");
        await app.type("two");
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Up");
        await app.type("!");
        await app.waitFor("one!");
        await app.waitFor("two");
      });
    },
  },
  {
    id: "composer.hint-line",
    area: "composer",
    title: "The hint line sits under the composer, inside the window, at wide and narrow sizes",
    async run(t) {
      const app = await ready(t);
      // A narrow window drops the hint line (the Send button is the cue), so only wide sizes show it.
      const wide = app.size.cols >= 60;
      await t.step("hint is directly below the composer row", async () => {
        const box = await app.locate("Message SyPi");
        if (!wide) {
          expect((await app.find(/Enter to send/u)).length === 0, "a narrow window shows the hint");
          return;
        }
        const hint = await app.locate(/Enter to send/u);
        expect(hint.row > box.row && hint.row - box.row <= 3, "hint is not under the composer");
      });
      await t.step("narrow window keeps the hint whole and inside", async () => {
        await app.resize(60, 30);
        await app.expectStable(undefined, { ms: 600 });
        const hint = await app.locate(/Enter to send/u);
        expect(hint.col + hint.width <= 60, "hint is clipped at 60 columns");
        await app.locate("Message SyPi");
      });
    },
  },
  {
    id: "composer.queue",
    area: "composer",
    title:
      "A message sent while a turn runs is queued; a stopped turn pauses the queue and Resume works",
    fixture: { scripts: spin },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\n");
      const app = await ready(t);
      await startRunning(app);
      await t.step("a second message is listed as queued", async () => {
        await send(app, "queued one");
        await app.waitFor(/Queue · 2 items/u);
        await expandQueue(app);
        await app.waitFor(/queued\s+queued one/u);
      });
      await t.step("Esc stops the turn; the queue shows paused with Resume", async () => {
        await app.press("Esc");
        await app.waitFor(/Queue paused/u);
        await app.waitFor(/paused\s+queued one/u);
      });
      await t.step("Resume queue sends it and the model answers", async () => {
        await app.clickId("queue-continue");
        await app.waitFor(REPLY, { timeoutMs: 30000 });
        await app.waitGone(/Queue paused/u);
      });
    },
  },
  {
    id: "composer.queue-behind-pages",
    area: "composer",
    title: "A paused queue and the stop line stay out of a full-screen page such as Settings",
    fixture: { scripts: spin },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\n");
      const app = await ready(t, { cols: 45, rows: 60 });
      await startRunning(app);
      await send(app, "queued one");
      await app.waitFor(/Queue · 2 items/u);
      await app.press("Esc");
      await app.waitFor(/Queue paused/u);
      await t.step("Settings does not draw the queue or the stop line", async () => {
        await command(app, "/settings");
        await app.waitFor("Search settings");
        await app.waitGone(/Queue paused/u);
        await app.waitGone("Resume queue");
        await app.waitGone(/^\s*Stopped\s*$/mu);
      });
      await t.step("closing Settings brings the paused queue back", async () => {
        await app.press("Esc");
        await app.waitFor(/Queue paused/u);
      });
    },
  },
  {
    id: "composer.queue-remove",
    area: "composer",
    title: "Remove on a queued message drops it from the queue",
    fixture: { scripts: spin },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\n");
      const app = await ready(t);
      await startRunning(app);
      await send(app, "drop me");
      await expandQueue(app);
      await app.waitFor(/queued\s+drop me/u);
      await t.step("click Remove", () => app.clickId("queue-remove-1"));
      await t.step("the queue entry is gone", () => app.waitGone(/queued\s+drop me/u));
    },
  },
  {
    id: "composer.stop",
    area: "composer",
    title: "Esc stops a running turn and says so; the composer takes a new message",
    fixture: { scripts: spin },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\n");
      const app = await ready(t);
      await startRunning(app);
      await app.press("Esc");
      await t.step("the turn stops (Send is back, status leaves running)", async () => {
        await app.waitFor("Send", { timeoutMs: 20000 });
        await app.waitFor(/cancelled|stopped|idle/iu);
      });
      await t.step("a stopped turn is not reported as a failed request", async () => {
        await app.expectStable(undefined, { ms: 500 });
        const text = await app.text();
        expect(!/cut off|Request failed/u.test(text), `user stop shows a failure:\n${text}`);
      });
      await t.step("a new message is answered", async () => {
        await sendAndWait(app, "after the stop");
      });
    },
  },
  {
    id: "composer.stop-command",
    area: "composer",
    title: "/stop stops the running turn like Esc does",
    fixture: { scripts: spin },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\n");
      const app = await ready(t);
      await startRunning(app);
      await command(app, "/stop");
      await app.waitFor("Send", { timeoutMs: 20000 });
      await app.waitGone(/Allow once/u);
    },
  },
  {
    id: "composer.stop-continue",
    area: "composer",
    title: "Stop and continue queue stops the turn and then sends the queued message",
    fixture: { scripts: spin },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\n");
      const app = await ready(t);
      await startRunning(app);
      await send(app, "next up");
      await expandQueue(app);
      await app.waitFor(/queued\s+next up/u);
      await t.step("click 'Stop and continue queue'", () => app.clickId("queue-stop-continue"));
      await t.step("the queued message runs and is answered", async () => {
        await app.waitFor(REPLY, { timeoutMs: 30000 });
        await app.waitGone(/Queue paused/u);
      });
    },
  },
  {
    id: "composer.edit-last",
    area: "composer",
    title: "/edit loads the last message into the composer; /cancel-edit leaves it unchanged",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "typo mesage");
      await t.step("/edit puts the last message back in the composer", async () => {
        await command(app, "/edit");
        await app.waitFor((screen) => composerRow(screen)?.includes("typo mesage"));
      });
      await t.step("correcting and sending resends the fixed text", async () => {
        await app.press("Ctrl+A");
        await app.type("fixed message");
        await app.press("Enter");
        await app.waitFor("fixed message");
        await app.waitFor(REPLY, { nth: 1, timeoutMs: 30000 }).catch(() => undefined);
        await app.waitFor(() => modelRequests(t) >= 2);
      });
      await t.step("/cancel-edit after /edit restores an empty composer", async () => {
        await command(app, "/edit");
        await app.waitFor((screen) => composerRow(screen)?.includes("fixed message"));
        await command(app, "/cancel-edit");
        await app.waitFor("Message SyPi");
      });
    },
  },
  {
    id: "composer.focus",
    area: "composer",
    title:
      "Tab / Shift+Tab / F6 move focus between regions and the composer still gets the keys back",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "focus probe");
      const snapshot = async () => JSON.stringify((await app.screen({ cells: true })).cells);
      const start = await snapshot();
      await t.step("Tab changes the focused control (cells change)", async () => {
        await app.press("Tab");
        await app.waitFor(async () => (await snapshot()) !== start);
      });
      await t.step("Shift+Tab brings focus back: typing lands in the composer", async () => {
        await app.press("Shift+Tab");
        await app.type("tabbed-back");
        await app.waitFor("tabbed-back");
        await app.press("Ctrl+U").catch(() => undefined);
      });
      await t.step("F6 moves to another region, Esc comes back to the composer", async () => {
        await app.type("\x1b[17~");
        await app.waitFor(async () => (await snapshot()) !== start);
        await app.press("Esc");
        await app.expectStable(); // focus moves a frame after the key; typing must not race it
        await app.press("Shift+F6").catch(() => undefined);
        await app.expectStable();
        await app.type("typed back");
        await app.waitFor("typed back");
      });
    },
  },
  {
    id: "composer.search-field",
    area: "composer",
    title: "The shared search field takes typing, filters the list, and Esc gets out of it",
    async run(t) {
      const app = await ready(t);
      await command(app, "/projects");
      await app.waitFor("Search projects");
      await t.step("typing goes into the search field and filters", async () => {
        await app.type("zzz-nothing");
        await app.waitFor("zzz-nothing");
        await app.waitGone(/\bws\b.*session/u);
      });
      await t.step("Esc leaves the field and the dialog; the composer is usable", async () => {
        await app.press("Esc");
        // The typed text replaced the placeholder, so watch the typed text: it must leave with the field.
        await app.waitGone("zzz-nothing", { timeoutMs: 5000 }).catch(async () => {
          await app.press("Esc");
          await app.waitGone("zzz-nothing", { timeoutMs: 5000 });
        });
        await app.waitFor("Message SyPi");
        await app.type("free again");
        await app.waitFor("free again");
        expect(!/Search projects/u.test(await app.text()), "the search dialog is still open");
      });
      await t.step("clicking the field focuses it (typing lands there)", async () => {
        // The "free again" draft of the step above would turn the command into plain text.
        await app.press("Ctrl+U");
        await app.waitGone("free again");
        await command(app, "/projects");
        await app.clickId("projects-search");
        await app.type("ws");
        await app.waitFor(/⌕\s+ws/u);
      });
    },
  },
  {
    id: "composer.paste-options",
    area: "composer",
    title: "A large paste asks how to keep it (compact choices) and the choice is applied",
    async run(t) {
      const app = await ready(t);
      const big = Array.from({ length: 30 }, (_, i) => `pasted row ${i}`).join("\n");
      await app.paste(big);
      await t.step("a compact options menu appears with the choices", async () => {
        await app.waitFor("Keep as chip");
        await app.waitFor("Code block");
        await app.waitFor("Quoted block");
        await app.waitFor("Save to a file");
      });
      await t.step("the options sit together (not spread across the window)", async () => {
        const first = await app.locate("Keep as chip");
        const last = await app.locate("Save to a file");
        // A narrow window gives each choice a three-row tap target (three gaps), a wide one a row each.
        const reach = app.size.cols < 60 ? 9 : 6;
        expect(last.row - first.row <= reach, "paste choices are spread over too many rows");
        expect(
          last.col + last.width < 110,
          "the paste choices are stretched across the whole window",
        );
      });
      await t.step("clicking 'Code block' fences the paste", async () => {
        await app.clickId("composer-paste-option-fence");
        await app.waitGone("Keep as chip");
        await app.waitFor(/```|pasted row 0/u);
      });
    },
  },
  {
    id: "composer.paste-chip",
    area: "composer",
    title: "'Keep as chip' shows the paste as a chip and sending delivers it in full",
    async run(t) {
      const app = await ready(t);
      const big = Array.from({ length: 30 }, (_, i) => `chip row ${i}`).join("\n");
      await app.paste(big);
      await app.waitFor("Keep as chip");
      await app.clickId("composer-paste-option-chip");
      await t.step("a chip stands in for the text", async () => {
        await app.waitGone("Keep as chip");
        await app.waitFor(/Pasted|30 lines|lines/iu);
      });
      await t.step("the model receives the pasted text", async () => {
        await app.press("Enter");
        await app.waitFor(REPLY, { timeoutMs: 30000 });
        await app.waitFor(() => t.fixture.model.log().includes("chip row"));
      });
    },
  },
  {
    id: "composer.effort-feedback",
    area: "composer",
    title: "/effort gives visible feedback (a picker or a confirmation), not silence",
    async run(t) {
      const app = await ready(t);
      const before = (await app.screen()).text.join("\n");
      await command(app, "/effort");
      await t.step("something visible appears", async () => {
        const added = (screen) => screen.text.filter((line) => !before.includes(line)).join("\n");
        const FEEDBACK = /effort|reasoning|think|low|medium|high|not supported|no reasoning/iu;
        // The typed command and its menu row say "effort" too: the answer counts once they are gone.
        await app.waitGone("/effort", { timeoutMs: 5000 });
        // The picker opens once the runtime has answered; a quiet screen is not the answer.
        await app.waitFor((screen) => FEEDBACK.test(added(screen)), { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "composer.slash-accept",
    area: "composer",
    title: "Slash menu filters as you type and Tab / Enter accept the highlighted command",
    async run(t) {
      const app = await ready(t);
      await app.type("/ne");
      await t.step("menu is filtered to matching commands", async () => {
        await app.waitFor("/new");
        expect((await app.find("/quit")).length === 0, "filter did not narrow the list");
      });
      await t.step("Tab completes the command into the composer", async () => {
        await app.press("Tab");
        await app.waitFor((screen) => /\/new\b/u.test(composerRow(screen) ?? ""));
      });
      await t.step("Esc closes the menu and the draft stays", async () => {
        await app.press("Esc");
        await app.waitGone("╭", { timeoutMs: 5000 });
      });
    },
  },
];
