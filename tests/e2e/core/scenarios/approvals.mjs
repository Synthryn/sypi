import { readFileSync } from "node:fs";
import { join } from "node:path";
// Approvals: the card, the answers (once / session / always / deny), scrolling, agent questions, grants.
import { expect } from "../lib/expect.mjs";
import {
  approval,
  approvalMenu,
  command,
  echoStep,
  modelRequests,
  readStep,
  ready,
  send,
  workspaceFile,
  writeStep,
} from "./kit.js";

const BIG = Array.from({ length: 120 }, (_, i) => `big-line-${i}`).join("\n");
const ask = (args) => ({ steps: [{ tool: "ask", args }], final: "Asked." });
const scripts = {
  "run echo": { steps: [echoStep], final: "Echo finished." },
  "run twice": { steps: [echoStep, echoStep], final: "Both finished." },
  "read notes": { steps: [readStep], final: "Finished reading." },
  "write big": { steps: [writeStep("big.txt", BIG)], final: "Big written." },
  "ask single": ask({
    question: "Pick a colour?",
    mode: "single",
    options: [{ label: "Red" }, { label: "Blue" }],
  }),
  "ask multiple": ask({
    question: "Pick toppings?",
    mode: "multiple",
    options: [{ label: "Cheese" }, { label: "Olives" }, { label: "Basil" }],
  }),
  "ask text": ask({ question: "What is your name?", mode: "text", options: [] }),
};

const echoTurn = async (app, prompt = "please run echo") => {
  await send(app, prompt);
  await approval(app);
};

export default [
  {
    id: "approvals.card",
    area: "approvals",
    title: "The approval card says what and scope, offers Allow once / Deny, and hides internals",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await t.step("card names the action and its scope", async () => {
        await app.waitFor("Permission needed");
        await app.waitFor(/Scope:/u);
        await app.waitFor("/bin/echo e2e-ran-ok");
      });
      await t.step("primary Allow once and Deny buttons are there", async () => {
        await app.waitFor(/Allow once/u);
        await app.waitFor(/Deny/u);
      });
      await t.step("no 'requested by' / 'root' clutter", async () => {
        const text = await app.text();
        expect(!/requested by/iu.test(text), "card still says 'requested by'");
        expect(!/^\s*root:/mu.test(text), "card still shows a 'root:' line");
      });
      await t.step("the turn is held: nothing ran yet", async () => {
        expect(!(await app.text()).includes("exit 0"), "the command ran before approval");
      });
    },
  },
  {
    id: "approvals.card-write",
    area: "approvals",
    title: "A file write card shows the file and the change before it is allowed",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please write big");
      await approval(app);
      // The title wraps on a narrow window, so the verb and the file name are looked for apart.
      await app.waitFor(/create/u);
      await app.waitFor("big.txt");
      await app.waitFor("big-line-0");
    },
  },
  {
    id: "approvals.allow-once-diff",
    area: "approvals",
    title: "One click on Allow once of a file change card writes the file",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please write big");
      await approval(app);
      await app.waitFor("big-line-0");
      await app.clickId("approval-once");
      await app.waitFor("Big written.", { timeoutMs: 30000 });
      expect(
        readFileSync(join(t.fixture.workspace, "big.txt"), "utf8").includes("big-line-119"),
        "big.txt was not written",
      );
    },
  },
  {
    id: "approvals.allow-once",
    area: "approvals",
    title: "Clicking Allow once runs the tool and the turn continues to the model's answer",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await app.clickId("approval-once");
      await t.step("the tool ran and the model finished the turn", async () => {
        await app.waitFor("e2e-ran-ok", { timeoutMs: 30000 });
        await app.waitFor("Echo finished.", { timeoutMs: 30000 });
      });
      await t.step("no failure card, card is gone", async () => {
        await app.expectStable(undefined, { ms: 500 });
        const text = await app.text();
        expect(!/Request failed|cut off/u.test(text), `turn failed after allow:\n${text}`);
        expect(!/Allow once/u.test(text), "the approval card is still shown");
      });
    },
  },
  {
    id: "approvals.allow-once-key",
    area: "approvals",
    title: "Alt+O allows once",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await app.press("Alt+o");
      await app.waitFor("Echo finished.", { timeoutMs: 30000 });
    },
  },
  {
    id: "approvals.allow-once-asks-again",
    area: "approvals",
    title: "Allow once covers only that call: the next identical call asks again",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app, "please run twice");
      await app.clickId("approval-once");
      // The two cards read the same, so a frame without the first one may never be seen. The first
      // call's result in the transcript proves it was answered; the card on screen after it is the second.
      await t.step(
        "the first call ran, and the second identical call raises a new card",
        async () => {
          await app.waitFor("exit 0", { timeoutMs: 30000 });
          await approval(app);
        },
      );
      await app.clickId("approval-once");
      await app.waitFor("Both finished.", { timeoutMs: 30000 });
    },
  },
  {
    id: "approvals.allow-session",
    area: "approvals",
    title: "Allow for session: the same command later in the turn runs without asking",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app, "please run twice");
      await t.step("pick 'Allow for session' from the … menu", () => approvalMenu(app, "session"));
      // The runtime offers every call and the session grant answers the second one a few frames later,
      // so its card can flash for one frame: what counts is that nobody has to answer it.
      await t.step("the second call runs with no answer from the user", async () => {
        await app.waitFor("Both finished.", { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 400 });
        expect(!/Allow once/u.test(await app.text()), "a card is still waiting after the turn");
      });
    },
  },
  {
    id: "approvals.allow-session-key",
    area: "approvals",
    title: "Alt+Y allows for this session",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app, "please run twice");
      await app.press("Alt+y");
      await app.waitFor("Both finished.", { timeoutMs: 30000 });
    },
  },
  {
    id: "approvals.allow-always",
    area: "approvals",
    title: "Always allow (scoped to this program here) stops asking in later turns",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await t.step("the menu states the scope in words", async () => {
        await app.clickId("approval-more");
        await app.waitFor(/Always allow this program here/u);
        await app.waitFor(/Scope: \/bin\/echo/u);
      });
      await app.clickId("approval-more-pattern-program-in-folder");
      await app.waitFor("Echo finished.", { timeoutMs: 30000 });
      await t.step("a later turn runs the command without a card", async () => {
        await send(app, "again please run echo");
        await app.waitFor("Echo finished.", { nth: 1, timeoutMs: 30000 });
        expect(!/Allow once/u.test(await app.text()), "it asked again after Always allow");
      });
    },
  },
  {
    id: "approvals.allow-always-key",
    area: "approvals",
    title: "Ctrl+G always allows",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await app.press("Ctrl+G");
      await app.waitFor("Echo finished.", { timeoutMs: 30000 });
    },
  },
  {
    id: "approvals.deny",
    area: "approvals",
    title: "Deny stops the tool, the transcript says it was denied, and the model is told",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await app.clickId("approval-deny");
      await t.step("the command never ran", async () => {
        await app.waitGone(/Allow once/u);
        await app.expectStable(undefined, { ms: 800 });
        expect(!(await app.text()).includes("exit 0"), "the denied command ran");
      });
      await t.step("the transcript reports the denial", async () => {
        await app.waitFor("You denied this request", { timeoutMs: 20000 });
      });
      await t.step("the turn ends cleanly and the composer works", async () => {
        await app.waitFor("Message SyPi");
        await app.waitFor("Send");
      });
    },
  },
  {
    id: "approvals.deny-key",
    area: "approvals",
    title: "Ctrl+X denies",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await app.press("Ctrl+X");
      await app.waitGone(/Allow once/u);
      await app.waitFor("You denied this request", { timeoutMs: 20000 });
    },
  },
  {
    id: "approvals.menu-leave",
    area: "approvals",
    title: "The … menu opens and Esc closes it, after which the buttons still work",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await app.clickId("approval-more");
      await app.waitFor(/Allow for session/u);
      await app.press("Esc");
      await t.step(
        "menu closed and the approval is still pending (Esc did not stop the turn)",
        async () => {
          await app.waitGone(/Allow for session/u, { timeoutMs: 5000 });
          await app.expectStable(undefined, { ms: 500 });
          const text = await app.text();
          expect(
            /Allow once/u.test(text),
            `Esc closed the menu but also dropped the approval:\n${text}`,
          );
          expect(!/Stopped|cut off/u.test(text), "Esc on the menu stopped the turn");
        },
      );
      await t.step("Deny still answers the card", async () => {
        await app.clickId("approval-deny");
        await app.waitGone(/Allow once/u);
      });
    },
  },
  {
    id: "approvals.scroll",
    area: "approvals",
    title: "A long approval scrolls with Alt+Down/PageDown and the wheel, and can be answered",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please write big");
      await approval(app);
      await t.step("first lines show, last line is below the fold", async () => {
        await app.waitFor("big-line-0");
        expect((await app.find("big-line-119")).length === 0, "all 120 lines fit");
      });
      await t.step("Alt+PageDown moves the panel", async () => {
        await app.type("\x1b[6;3~");
        await app.waitGone("big-line-0", { timeoutMs: 8000 });
      });
      await t.step("wheel up brings the top back", async () => {
        await app.scroll(/big-line-\d+/u, "up", 60);
        await app.waitFor("big-line-0");
      });
      await t.step("wheel down scrolls towards the end of the change", async () => {
        await app.scroll(/big-line-\d+/u, "down", 200);
        await app.waitFor(async (screen) =>
          screen.text.some((line) => /big-line-(?:[89]\d|1\d\d)/u.test(line)),
        );
      });
      await t.step("the buttons are still on screen and work", async () => {
        await app.clickId("approval-once");
        await app.waitFor("Big written.", { timeoutMs: 30000 });
      });
    },
  },
  {
    id: "approvals.ask-single",
    area: "approvals",
    title:
      "Agent question (single choice): the options show, clicking one answers and the turn continues",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please ask single");
      await t.step("question and both options show", async () => {
        await app.waitFor("Pick a colour?", { timeoutMs: 30000 });
        await app.waitFor("Red");
        await app.waitFor("Blue");
      });
      await t.step("click Red answers it", async () => {
        await app.clickId("ask-option-red");
        await app.clickId("ask-submit");
        await app.waitFor("Asked.", { timeoutMs: 30000 });
      });
      await t.step("the model received the answer", async () => {
        await app.waitFor(() => t.fixture.model.log().includes("Red"));
      });
    },
  },
  {
    id: "approvals.ask-multiple",
    area: "approvals",
    title: "Agent question (multiple choice): toggling options then confirming answers",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please ask multiple");
      await app.waitFor("Pick toppings?", { timeoutMs: 30000 });
      await t.step("select two options", async () => {
        await app.clickId("ask-option-cheese");
        await app.clickId("ask-option-basil");
      });
      await t.step("confirm", async () => {
        await app.press("Enter");
        await app.waitFor("Asked.", { timeoutMs: 30000 });
      });
      await app.waitFor(() => /Cheese/u.test(t.fixture.model.log()));
    },
  },
  {
    id: "approvals.ask-text",
    area: "approvals",
    title: "Agent question (free text): the typed answer is visible and sent",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please ask text");
      await app.waitFor("What is your name?", { timeoutMs: 30000 });
      await t.step("typing is visible in the answer box", async () => {
        await app.type("Ada Lovelace");
        await app.waitFor("Ada Lovelace");
      });
      await t.step("Enter answers", async () => {
        await app.press("Enter");
        await app.waitFor("Asked.", { timeoutMs: 30000 });
        await app.waitFor(() => t.fixture.model.log().includes("Ada"));
      });
    },
  },
  {
    id: "approvals.ask-skip",
    area: "approvals",
    title: "Agent question can be skipped and the turn still finishes",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await send(app, "please ask single");
      await app.waitFor("Pick a colour?", { timeoutMs: 30000 });
      await t.step("Skip answers without a choice", async () => {
        await app.clickId("ask-skip").catch(() => app.press("Esc"));
        // The question stays in the transcript as a skipped card; only the dock goes away.
        await app.waitGone("Or type your own answer", { timeoutMs: 15000 });
      });
      await app.waitFor("Asked.", { timeoutMs: 30000 });
    },
  },
  {
    id: "approvals.permissions",
    area: "approvals",
    title: "/permissions lists a grant made by Always allow and revoking it empties the list",
    fixture: { scripts },
    async run(t) {
      const app = await ready(t);
      await echoTurn(app);
      await approvalMenu(app, "pattern-program-in-folder");
      await app.waitFor("Echo finished.", { timeoutMs: 30000 });
      await t.step("the grant is listed", async () => {
        await command(app, "/permissions");
        await app.waitFor("Permissions");
        await app.waitFor("/bin/echo");
      });
      await t.step("Revoke removes it", async () => {
        await app.clickId(await app.waitIdPrefix("grants-revoke-"));
        await app.waitGone("/bin/echo", { timeoutMs: 15000 });
        await app.waitFor(/No permission is granted/u);
      });
      await t.step("Esc closes the dialog", async () => {
        await app.press("Esc");
        await app.waitGone("Permissions", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "approvals.permissions-esc",
    area: "approvals",
    title: "/permissions closes with Esc straight after it opens, with no grant to focus",
    async run(t) {
      const app = await ready(t);
      await command(app, "/permissions");
      await app.waitFor("No permission is granted");
      await app.press("Esc");
      await app.waitGone("Permissions", { timeoutMs: 5000 });
    },
  },
  {
    id: "approvals.cut-off-turn",
    area: "approvals",
    title:
      "A file read held on approval continues after Allow without a 'reply was cut off' failure",
    fixture: { scripts },
    async run(t) {
      workspaceFile(t, "notes.txt", "alpha\nbeta\n");
      const app = await ready(t);
      await send(app, "please read notes");
      await approval(app);
      await app.clickId("approval-once");
      await t.step("the turn finishes", () =>
        app.waitFor("Finished reading.", { timeoutMs: 30000 }),
      );
      await t.step("no cut-off failure and the queue is not paused", async () => {
        await app.expectStable(undefined, { ms: 500 });
        const text = await app.text();
        expect(!/cut off|Request failed/u.test(text), `failure after Allow:\n${text}`);
        expect(!/Queue paused/u.test(text), "queue paused by itself");
      });
      await t.step("the next message goes through", async () => {
        await send(app, "and again please read notes");
        await approval(app);
        await app.clickId("approval-once");
        await app.waitFor("Finished reading.", { nth: 1, timeoutMs: 30000 });
      });
    },
  },
  {
    id: "approvals.retry-after-failure",
    area: "approvals",
    title: "After a failed turn the Retry button sends the same message again",
    fixture: { scripts: { "break it": { error: 500, message: "upstream exploded" } } },
    async run(t) {
      const app = await ready(t);
      await send(app, "please break it");
      await app.waitFor("Request failed", { timeoutMs: 30000 });
      const before = modelRequests(t);
      await app.clickId("failed-retry");
      await app.waitFor(() => modelRequests(t) > before, { timeoutMs: 20000 });
    },
  },
];
