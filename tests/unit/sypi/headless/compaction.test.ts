import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { io, run, sse, start, toolCall } from "./harness.ts";

/**
 * A reply of calls that cannot be run: each still takes a record of the conversation, without the
 * cost of running a tool. A turn may hold three such replies.
 */
const unrunnable = (round: number) =>
  sse(
    {
      tool_calls: Array.from({ length: 36 }, (_, index) => ({
        index,
        id: `call-${round}-${index}`,
        type: "function",
        function: { name: "no_such_tool", arguments: "{}" },
      })),
    },
    "tool_calls",
  );

it("sypi --print compacts at the record limit and finishes instead of waiting for an answer", async () => {
  let replies = 0;
  const runtime = await start({
    files: true,
    fetcher: (body) => {
      // The summary request is the one that carries the summary prompt.
      if (body.includes("concise handoff summary"))
        return Promise.resolve(sse({ content: "Earlier: read the note." }, "stop"));
      replies += 1;
      // 112 records from the calls that cannot run, then reads until well past the limit of 128.
      if (replies <= 3) return Promise.resolve(unrunnable(replies));
      return Promise.resolve(
        replies <= 14
          ? toolCall("read", { path: "note.txt" }, `call-${replies}`)
          : sse({ content: "All done." }, "stop"),
      );
    },
  });
  writeFileSync(join(runtime.workspace, "note.txt"), "note\n");
  const streams = io();
  const rc = await run(runtime, ["--print", "go", "--allow", "read"], streams);
  expect(rc).toBe(0);
  expect(streams.err).toContain(
    "compacted the conversation without asking (conversation record limit)",
  );
  expect(streams.out).toContain("All done.");
});
