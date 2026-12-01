import type { FixtureScript } from "./runtime.ts";

const PATH =
  "packages/runtime/src/service/some/deeply/nested/directory/with-a-very-long-file-name-that-never-fits.test.ts";
const SENTENCE =
  "The scheduler wakes every worker, replays the journal in order, and only then lets the next turn begin, so a slow disk never reorders what the model saw. ";

/** Long wrapped text: a long user line, markdown paragraphs, long paths in tool cards and unbroken output. */
export const wrapped: FixtureScript = {
  async run(turn) {
    turn.begin(`Look at ${PATH} and explain why ${SENTENCE.repeat(2)}`);
    await turn.say(
      "assistant-1",
      "assistant",
      `${SENTENCE.repeat(3)}\n\nSee \`${PATH}:120\` for the failing case; ${SENTENCE}`,
    );
    await turn.tool("tool-read-1", "read", JSON.stringify({ path: PATH }), [
      `${SENTENCE.repeat(2)}\n`,
      `${"x".repeat(150)}\n`,
      `${PATH}:${"9".repeat(40)}\n`,
    ]);
    await turn.tool(
      "tool-bash-1",
      "bash",
      JSON.stringify({ command: `grep -rn "${SENTENCE.slice(0, 60)}" ${PATH}` }),
      [`${PATH}:12: ${SENTENCE}\n`, `${"y".repeat(130)}\n`],
    );
    await turn.say("assistant-2", "assistant", `${SENTENCE.repeat(2)}`);
  },
};
