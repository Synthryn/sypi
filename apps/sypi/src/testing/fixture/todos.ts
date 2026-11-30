import type { FixtureScript } from "./runtime.ts";

const PLAN = [
  ["Investigate", ["Read the failing log", "Reproduce the crash", "Find the faulty parser"]],
  ["Fix", ["Patch the parser", "Add a regression test", "Run the unit suite"]],
  ["Ship", ["Update the changelog", "Open the pull request"]],
] as const;

/** A three-phase plan part way through: a finished phase, the current one open, one untouched. */
export const todos: FixtureScript = {
  async run(turn) {
    turn.begin("Fix the parser crash and ship it.");
    await turn.say("assistant-1", "assistant", "I will plan this in three phases. ");
    const phases = PLAN.map(([name, items]) => ({ name, items }));
    await turn.tool("tool-todo-1", "todo", JSON.stringify({ op: "init", phases }), []);
    let at = 0;
    turn.todos(
      PLAN.map(([name, items]) => ({
        name,
        items: items.map((content) => {
          const status = at < 4 ? "done" : at === 4 ? "in_progress" : "pending";
          at += 1;
          return { content, status } as const;
        }),
      })),
    );
    const done = JSON.stringify({ op: "done", task: "Patch the parser" });
    await turn.tool("tool-todo-2", "todo", done, []);
    await turn.say("assistant-2", "assistant", "Parser patched; writing the regression test now.");
  },
};
