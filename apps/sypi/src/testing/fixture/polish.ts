import type { FixtureScript } from "./runtime.ts";

/** A reply with a heading, a code block with a long line, a list, a quote and a table. */
export const polish: FixtureScript = {
  async run(turn) {
    turn.begin("Fix the retry loop.");
    await turn.say(
      "assistant-1",
      "assistant",
      [
        "## Plan",
        "",
        "I traced the failure to the **retry loop** in `client.ts`. Here is the fix:",
        "",
        "```ts",
        "export async function retry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {",
        "  for (let i = 0; i < attempts; i += 1) {",
        '    try { return await run(); } catch (error) { if (i === attempts - 1) throw new Error("retry gave up", { cause: error }); }',
        "  }",
        '  throw new Error("unreachable");',
        "}",
        "```",
        "",
        "- Backoff is now capped at *five seconds*",
        "- Errors keep their original `cause`",
        "",
        "> Run the type check before you push.",
        "",
        "| File | Change |",
        "| --- | --- |",
        "| client.ts | retry loop |",
        "| retry.test.ts | new cases |",
      ].join("\n"),
    );
  },
};
