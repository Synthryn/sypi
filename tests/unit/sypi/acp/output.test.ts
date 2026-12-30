import { expect, it } from "vitest";
import { toolReporter } from "../../../../apps/sypi/src/acp/tools.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { sse, start } from "../headless/harness.ts";
import { editor, init, newSession, words } from "./editor.ts";

it.each([
  ["a tool's own words are passed on, whatever they begin with", false, "Tool result · secret"],
  ["the runtime's line for a call with no output is not", true, ""],
] as const)("%s", (_, noResult, shown) => {
  const client = createClientStore();
  const output = "Tool result · secret";
  const base = { sessionId: "s", seq: 1 };
  client.push(
    {
      ...base,
      type: "toolcall.started",
      messageId: "c",
      toolCallId: "c",
      name: "docs.get",
      input: "",
    },
    {
      ...base,
      seq: 2,
      type: "toolcall.output",
      toolCallId: "c",
      text: output,
      ...(noResult ? { noResult: true as const } : {}),
    },
  );
  client.flush();
  const sent: Record<string, unknown>[] = [];
  const tools = toolReporter(client, "/work", (_session, body) => sent.push(body));
  tools.finished("s", { type: "tool_finished", id: "c", name: "docs.get", status: "done", output });
  expect(sent.at(-1)?.["rawOutput"]).toBe(shown);
  client.dispose();
});

it("keeps the text before a refused call apart from the answer after it", async () => {
  let asked = 0;
  const runtime = await start({
    files: true,
    fetcher: async () => {
      if (asked++ > 0) return sse({ content: "The answer is four." }, "stop");
      return sse(
        {
          content: "Let me read it.",
          tool_calls: [
            { index: 0, id: "c1", type: "function", function: { name: "read", arguments: "{}" } },
          ],
        },
        "tool_calls",
      );
    },
  });
  const e = await editor(runtime);
  await init(e);
  const sessionId = await newSession(e);
  await e.call("session/prompt", { sessionId, prompt: words("go") });
  expect(e.text()).toBe("Let me read it.\nThe answer is four.");
  expect(e.updates).toContainEqual(
    expect.objectContaining({ sessionUpdate: "tool_call_update", status: "failed" }),
  );
  await e.close();
});
