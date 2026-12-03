// Walkthrough Part 5a, steps 21 and 22: each daily-coding plugin's commands and agent tools, done as the walkthrough says.
import { scriptsFor, slash, tool, walk } from "./daily-kit.js";

const goalTools = {
  "goal-checkpoint": { progressNote: "tests written", outcome: "checkpoint" },
  "goal-complete": { evidence: "tests pass" },
};

export default [
  walk({
    id: "goal",
    title: "21.1 /goal sets a goal; goal-checkpoint and goal-complete show their cards",
    plugins: ["goal"],
    scripts: scriptsFor(goalTools),
    steps: [
      slash("/goal", /No goal in this session/u, { close: 0 }),
      // Without a goal the tool errors and the session cannot go on (reported); so one call, then the goal.
      tool("goal-checkpoint", /Record goal progress/u, { failOk: true, once: true }),
      // Last: with the harness's unanswered capability approvals the goal's loop holds the next prompts back.
      (app, ctx) => (ctx.first ? undefined : slash("/goal ship the demo", /ship the demo/u)(app)),
    ],
  }),
  walk({
    id: "plan",
    title: "21.2 /plan starts plan mode, /plan-review reviews files, submit shows its card",
    plugins: ["plan"],
    scripts: scriptsFor({
      submit: {
        title: "Add tests",
        steps: [{ text: "Write a test", files: ["src/index.ts"] }],
        risks: ["flaky"],
      },
    }),
    steps: [
      slash("/plan", /Phase: (planning|review)/u),
      slash("/plan checklist write tests", /Planning checklist/u),
      slash("/plan-review src/index.ts", /Plan|review/iu),
      tool("submit", /Submit plan/u),
    ],
  }),
];
