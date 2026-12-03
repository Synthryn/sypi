// Walkthrough Part 5a, steps 21.3 to 21.13: agent helpers.
import { command } from "./kit.js";
import { closePanels, scriptsFor, slash, tool, walk } from "./daily-kit.js";

export default [
  walk({
    id: "subagents",
    title: "21.3 /delegate explains itself; delegate-tool shows its card",
    plugins: ["subagents"],
    scripts: scriptsFor({ "delegate-tool": { role: "general", task: "Say hello" } }),
    steps: [
      slash("/delegate", /Use \/delegate <role> <task>/u),
      tool("delegate-tool", /Delegate task/u),
    ],
  }),
  // Its own app: a failed approved tool leaves the session unable to take another prompt.
  walk({
    id: "subagents-apply",
    title: "21.3 delegate-apply shows its card",
    plugins: ["subagents"],
    scripts: scriptsFor({ "delegate-apply": { child: "none", action: "discard" } }),
    steps: [tool("delegate-apply", /Apply delegated work/u, { failOk: true, once: true })],
  }),
  walk({
    id: "memory",
    title:
      "21.4 the Memory sheet opens with /memory; memory.write and memory.read show their cards",
    plugins: ["memory"],
    scripts: scriptsFor({
      "memory.write": { id: "editor", text: "Prefers tabs", source: "user" },
      "memory.read": { id: "editor" },
    }),
    steps: [
      tool("memory.write", /Save memory/u),
      tool("memory.read", /Read memory/u),
      slash("/memory", /Prefers tabs/u),
      // The sheet's Forget button deletes a memory; last, so the size before it still has one to show.
      async (app, ctx) => {
        if (ctx.first) return;
        await command(app, "/memory");
        await app.waitFor(/Prefers tabs/u);
        await app.tap(/Forget/u);
        await app.waitFor(/Forget this for good\?/u); // the question stays on one row, not split beside the buttons
        await app.tap(/Yes, forget/u);
        await app.waitFor(/0 of 0/u, { timeoutMs: 10000 });
        await closePanels(app, 2);
      },
    ],
  }),
  walk({
    id: "checkpoints",
    title: "21.5 /rewind and /undo say there is nothing to restore yet",
    plugins: ["checkpoints"],
    steps: [slash("/rewind", /No checkpoints yet/u), slash("/undo", /Nothing to undo/u)],
  }),
  walk({
    id: "review",
    title: "21.6 /review reviews the working diff in a Code review panel",
    plugins: ["review"],
    steps: [slash("/review", /Code review/u, { settle: 2500 })],
  }),
  walk({
    id: "advisor",
    title: "21.7 /advisor shows its state; consult shows its card",
    plugins: ["advisor"],
    scripts: scriptsFor({ consult: { question: "Is this plan sound?" } }),
    steps: [
      slash("/advisor", /Auto mode off/u),
      tool("consult", /Ask the advisor/u, { failOk: true, once: true }),
    ],
  }),
  walk({
    id: "reducer",
    title: "21.8 original-read shows its card",
    plugins: ["reducer"],
    scripts: scriptsFor({
      "original-read": { submissionId: "none", effectId: "none", offset: 0, length: 100 },
    }),
    steps: [tool("original-read", /Read original output/u, { failOk: true, once: true })],
  }),
  walk({
    id: "stream-rules",
    title: "21.9 /rules lists the rules and their hit counts",
    plugins: ["stream-rules"],
    steps: [slash("/rules", /Watching 2 rules/u)],
  }),
  walk({
    id: "shell-hooks",
    title: "21.10 /hooks says there are no hooks and where to add one",
    plugins: ["shell-hooks"],
    // Twice: the second run must bring the panel back after Esc closed the first.
    steps: [slash("/hooks", /No hooks yet/u), slash("/hooks", /No hooks yet/u)],
  }),
  walk({
    id: "skills-registry",
    title: "21.11 /skills opens Browse; skill.create shows its card",
    plugins: ["skills-registry"],
    scripts: scriptsFor({
      "skill.create": { name: "demo-skill", description: "A demo", body: "# Demo\n" },
    }),
    steps: [
      slash("/skills", /Search with \/skills search/u),
      tool("skill.create", /Create skill/u, {
        once: true,
        choose: { when: /Review before saving/u, tap: /Cancel(?!\.)/u },
      }),
    ],
  }),
  walk({
    id: "codemode",
    title: "21.12 the run tool shows its card",
    plugins: ["codemode"],
    scripts: scriptsFor({ run: { code: "return 1 + 1;" } }),
    steps: [tool("run", /Run program/u)],
  }),
  walk({
    id: "eval-kernel",
    title: "21.13 /eval shows the kernels; eval.run and eval.reset show their cards",
    plugins: ["eval-kernel"],
    scripts: scriptsFor({
      "eval.run": { language: "javascript", code: "1 + 1" },
      "eval.reset": {},
    }),
    steps: [
      slash("/eval", /Code kernels/u),
      tool("eval.run", /Run code/u),
      tool("eval.reset", /Reset kernel/u),
    ],
  }),
];
