import { expect, it } from "vitest";
import { toolReporter } from "../../../../apps/sypi/src/acp/tools.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";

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
