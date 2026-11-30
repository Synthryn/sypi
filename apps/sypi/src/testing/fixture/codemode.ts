import type { FixtureScript } from "./runtime.ts";

const PARENT = "call-cm-1";

/** A code-mode run: nested calls are `<parent>::<n>`; the parent ends with a structured result. */
export const codemode: FixtureScript = {
  async run(turn) {
    turn.begin("Read the config, try a command and search for the retry helper.");
    await turn.say("assistant-1", "assistant", "Running one script for all three. ");
    const result = JSON.stringify({
      ok: true,
      result: { files: 1, matches: 4 },
      diagnostics: [{ level: "warning", message: "command denied: rm -rf build" }],
      calls: 3,
    });
    await Promise.all([
      turn.tool(
        PARENT,
        "codemode__run",
        JSON.stringify({
          code: "await tools.read('config.toml'); await tools.command('rm -rf build'); await tools.search('retry')",
        }),
        [result],
        undefined,
        900,
      ),
      (async () => {
        await turn.sleep(150);
        await turn.tool(`${PARENT}::0`, "read", JSON.stringify({ path: "config.toml" }), [
          '[app]\nname = "demo"\n',
        ]);
        await turn.tool(
          `${PARENT}::1`,
          "command",
          JSON.stringify({ command: "rm -rf build" }),
          [],
          {
            status: "failed",
            error: "denied by policy",
          },
        );
        await turn.tool(
          `${PARENT}::2`,
          "search",
          JSON.stringify({ pattern: "retry", path: "src" }),
          ["src/retry.ts:3: export async function retry\n"],
        );
      })(),
    ]);
    await turn.say(
      "assistant-2",
      "assistant",
      "The read and search worked; the delete was denied.",
    );
  },
};
