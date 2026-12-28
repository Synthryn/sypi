import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { io, run, sse, start, toolCall } from "./harness.ts";

it("sypi --print compacts at the record limit and finishes instead of waiting for an answer", async () => {
  let reads = 0;
  const runtime = await start({
    files: true,
    fetcher: (body) => {
      // The summary request is the one that carries the summary prompt.
      if (body.includes("concise handoff summary"))
        return Promise.resolve(sse({ content: "Earlier: read the note." }, "stop"));
      reads += 1;
      return Promise.resolve(
        reads <= 70
          ? toolCall("read", { path: "note.txt" }, `call-${reads}`)
          : sse({ content: "All done." }, "stop"),
      );
    },
  });
  writeFileSync(join(runtime.workspace, "note.txt"), "note\n");
  const streams = io();
  const rc = await run(runtime, ["--print", "go", "--allow", "read"], streams);
  expect(rc).toBe(0);
  expect(streams.err).toContain("compacted the conversation without asking");
  expect(streams.out).toContain("All done.");
}, 60_000);
