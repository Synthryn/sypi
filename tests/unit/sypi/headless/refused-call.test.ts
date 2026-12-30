import { describe, expect, it } from "vitest";
import { io, ndjson, run, sse, start, toolCall } from "./harness.ts";

const chunk = (delta: Record<string, unknown>, finish: string | null) =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

/** One reply that says `text` first, when there is any, and then makes a call that cannot run. */
const refusedCall = (text: string, name: string, id: string): Response => {
  if (text === "") return toolCall(name, { nope: 1 }, id);
  const call = {
    tool_calls: [
      {
        index: 0,
        id,
        type: "function",
        function: { name, arguments: JSON.stringify({ nope: 1 }) },
      },
    ],
  };
  return new Response(
    `${chunk({ role: "assistant", content: text }, null)}${chunk(call, null)}${chunk({}, "tool_calls")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
};

/** A model that makes `calls`, one per request, and then answers. */
const model = (calls: readonly (readonly [text: string, tool: string])[]) => {
  let asked = 0;
  return () => {
    const call = calls[asked++];
    return Promise.resolve(
      call === undefined
        ? sse({ content: "The answer is four." }, "stop")
        : refusedCall(call[0], call[1], `call-${asked}`),
    );
  };
};

describe("a call refused for its arguments or its name", () => {
  it.each([
    ["bad arguments after text", [["Let me read it.", "read"]], "Let me read it.\n"],
    ["an unknown tool after text", [["Let me look.", "no_such_tool"]], "Let me look.\n"],
    ["bad arguments and no text", [["", "read"]], ""],
    [
      "two refused calls in a row",
      [
        ["Let me read it.", "read"],
        ["Let me try again.", "no_such_tool"],
      ],
      "Let me read it.\nLet me try again.\n",
    ],
  ] as const)("--print writes the answer after %s", async (_, calls, before) => {
    const runtime = await start({ files: true, fetcher: model(calls) });
    const streams = io();
    expect(await run(runtime, ["--print", "go"], streams)).toBe(0);
    expect(streams.out).toBe(`${before}The answer is four.\n`);
  });

  it.each([
    ["read", "do not match the tool's schema"],
    ["no_such_tool", "there is no tool with that name"],
  ])("shows a failed call of %s where it was made, saying why", async (tool, why) => {
    const runtime = await start({ files: true, fetcher: model([["Let me try.", tool]]) });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", text: "go" });
    await session.next({ type: "done" });
    const seen = session.events.filter((event) =>
      ["text", "tool_started", "tool_finished"].includes(String(event["type"])),
    );
    expect(seen.map((event) => event["type"])).toEqual([
      "text",
      "tool_started",
      "tool_finished",
      "text",
    ]);
    const finished = seen[2];
    expect(finished).toMatchObject({ name: tool, status: "failed" });
    expect(finished?.["output"]).toContain(why);
    // The model can correct such a call: nobody refused it, so the run does not fail for it.
    expect(finished?.["refused"]).toBeUndefined();
    session.input.end();
    await session.finished;
  });

  it("--mode ndjson sends the answer before done", async () => {
    const runtime = await start({ files: true, fetcher: model([["Let me read it.", "read"]]) });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", text: "go" });
    await session.next({ type: "done" });
    const until = session.events.slice(
      0,
      session.events.findIndex((event) => event["type"] === "done"),
    );
    expect(
      until.flatMap((event) => (event["type"] === "text" ? [event["text"]] : [])).join(""),
    ).toBe("Let me read it.The answer is four.");
    session.input.end();
    await session.finished;
  });
});
