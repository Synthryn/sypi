// Walkthrough steps 21-23 (half 1 plugins) that the plugin-daily walks leave out: real goal and checkpoint
// state, the plan-review refusal, and the Memory sheet from the palette.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";
import {
  closePanels,
  expectClean,
  runSlash,
  scriptsFor,
  SIZES,
  tool,
  useTool,
} from "./daily-kit.js";

// session.mjs turns "Ctrl+Shift+P" into plain Ctrl+P; this is the real chord in the kitty keyboard protocol.
const CTRL_SHIFT_P = "\x1b[112;6u";
const KICKOFF = "Work on the goal now.";
const flat = (screen) => screen.text.join(" ").replace(/\s+/gu, " ");

/** One app per scenario: `steps` run at 150x44, then at 45x60. */
const scenario = ({ id, title, plugins, scripts = {}, steps }) => ({
  id: `walk-steps-d.${id}`,
  area: "walk-steps-d",
  title,
  timeoutMs: 150000,
  fixture: { plugins, calm: true, scripts },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES)
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        for (const step of steps) await step(app, { cols, first: cols === SIZES[0][0], t });
      });
  },
});

export default [
  scenario({
    id: "goal-tools",
    title:
      "21.1 with a goal set, goal-checkpoint and goal-complete show their cards and the goal ends",
    plugins: ["goal"],
    scripts: {
      [KICKOFF]: { steps: [{ text: "Kickoff answered." }] },
      ...scriptsFor({
        "goal-checkpoint": { progressNote: "tests written", outcome: "checkpoint" },
        "goal-complete": { evidence: "tests pass" },
      }),
    },
    steps: [
      async (app, ctx) => {
        if (!ctx.first) return;
        await command(app, "/goal Make the build green");
        await app.waitFor("Permission", { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 1500 }); // presses are ignored for the card's first second
        await app.click({ text: "Allow", last: true });
        await app.waitFor("Kickoff answered.", { timeoutMs: 30000 });
        const text = await useTool(app, ctx.t, "goal-checkpoint");
        expect(/Record goal progress/u.test(text), `no checkpoint card:\n${text}`);
      },
      async (app, ctx) => {
        if (ctx.first) return;
        const text = await useTool(app, ctx.t, "goal-complete");
        expect(/Complete goal/u.test(text), `no completion card:\n${text}`);
        await command(app, "/goal");
        await app.waitFor(/complete/iu, { timeoutMs: 15000 });
        await closePanels(app, 2);
      },
    ],
  }),
  scenario({
    id: "plan-review-needs-checklist",
    title:
      "21.2 /plan-review with files but no checklist says to create one with /plan checklist first",
    plugins: ["plan"],
    steps: [
      async (app) => {
        await command(app, "/plan-review src/index.ts");
        await app.waitFor(
          (screen) => /Create a plan with \/plan checklist first/u.test(flat(screen)),
          {
            timeoutMs: 15000,
          },
        );
        await expectClean(app, "/plan-review");
        await app.expectStable(undefined, { ms: 400 });
      },
    ],
  }),
  scenario({
    id: "checkpoints-undo",
    title:
      "21.5 after the agent writes a file, /rewind lists that turn and /undo takes the file away again",
    plugins: ["checkpoints"],
    scripts: scriptsFor({
      write: {
        path: "agent-note.txt",
        mode: "create",
        expectedRevision: "target-absent",
        content: "hi\n",
      },
    }),
    steps: [
      async (app, ctx) => {
        if (!ctx.first) return;
        const file = join(ctx.t.fixture.workspace, "agent-note.txt");
        await useTool(app, ctx.t, "write");
        expect(existsSync(file), "the agent's write never reached the project");
        const rewind = await runSlash(app, "/rewind", /agent-note\.txt/u);
        expect(/#1\b.*1 file/su.test(rewind), `/rewind does not list the turn:\n${rewind}`);
        const undo = await runSlash(app, "/undo", /Restored 1 file/u);
        expect(/agent-note\.txt/u.test(undo), `/undo does not name the file:\n${undo}`);
        expect(!existsSync(file), "/undo left the agent's file in the project");
      },
      async (app, ctx) => {
        if (ctx.first) return;
        const text = await runSlash(app, "/rewind", (screen) =>
          /all\s+reverted/u.test(flat(screen)),
        );
        expect(/#1\b/u.test(text), `the reverted turn is not listed:\n${text}`);
      },
    ],
  }),
  scenario({
    id: "memory-palette",
    title: "21.4 the Memory sheet opens from the palette and lists what the agent stored",
    plugins: ["memory"],
    scripts: scriptsFor({ "memory.write": { id: "editor", text: "Prefers tabs", source: "user" } }),
    steps: [
      tool("memory.write", /Save memory/u, { once: true }),
      async (app) => {
        await app.type(CTRL_SHIFT_P);
        await app.waitFor("Command palette");
        await app.type("Memory");
        await app.expectStable(undefined, { ms: 400 });
        await app.press("Enter");
        await app.waitFor(/Prefers tabs/u, { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
        await expectClean(app, "the Memory sheet");
        await closePanels(app, 2);
      },
    ],
  }),
];
