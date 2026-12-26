import { describe, expect, it } from "vitest";
import { ndjson, sse, start, toolCall } from "./harness.ts";

const LOOKUP = {
  name: "lookup",
  description: "Look a word up in the host's dictionary.",
  parameters: { type: "object", properties: { word: { type: "string" } } },
};
/** Answers the consent prompt of the host tool `lookup`; `--allow` never does. */
const allowLookup = async (session: ReturnType<typeof ndjson>): Promise<void> => {
  const request = await session.next({ type: "approval_request", tool: "lookup" });
  session.input.send({
    type: "approval_answer",
    approvalId: request["approvalId"],
    choice: "once",
  });
};
const asks = (body: string): Response =>
  body.includes('"role":"tool"')
    ? sse({ content: "All done." }, "stop")
    : toolCall("lookup", { word: "otter" });

describe("sypi --mode ndjson host tools", () => {
  it("refuses set_host_tools while headless.hostTools is off and offers the model nothing", async () => {
    const runtime = await start({ fetcher: (body) => Promise.resolve(asks(body)) });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "set_host_tools", id: 1, tools: [LOOKUP] });
    const refusal = await session.next({ type: "error", id: 1 });
    expect(refusal["message"]).toContain("headless.hostTools is off");
    session.input.send({ type: "prompt", text: "hello" });
    await session.next({ type: "done" });
    // The fake model calls the tool anyway, so its refused call is in the history; no request offers it.
    expect(runtime.bodies.length).toBeGreaterThan(0);
    for (const body of runtime.bodies) {
      const { tools } = JSON.parse(body) as { tools?: unknown };
      expect(JSON.stringify(tools ?? [])).not.toContain("lookup");
    }
    session.input.end();
    await session.finished;
  });

  it("sends the model's call to the host and the host's result back to the model", async () => {
    const runtime = await start({
      hostTools: true,
      fetcher: (body) => Promise.resolve(asks(body)),
    });
    const session = ndjson(runtime, ["--allow", "lookup"]);
    await session.next({ type: "ready" });
    session.input.send({ type: "set_host_tools", id: 1, tools: [LOOKUP] });
    await session.next({ type: "response", command: "set_host_tools", id: 1 });
    session.input.send({ type: "prompt", text: "define it" });
    await allowLookup(session);
    const call = await session.next({ type: "host_tool_call", toolName: "lookup" });
    expect(call["arguments"]).toEqual({ word: "otter" });
    // The model's own id for the call (see toolCall in the harness), not the runtime's call id.
    expect(call["toolCallId"]).toBe("call-lookup");
    expect(call["id"]).not.toBe("call-lookup");
    // A partial result keeps the call alive; the final one nests `content` in `result`.
    session.input.send({
      type: "host_tool_update",
      id: call["id"],
      partialResult: { content: [{ type: "text", text: "thinking" }] },
    });
    await session.next({ type: "response", command: "host_tool_update" });
    session.input.send({
      type: "host_tool_result",
      id: call["id"],
      result: { content: [{ type: "text", text: "a hairstyle" }] },
    });
    await session.next({ type: "response", command: "host_tool_result" });
    await session.next({ type: "done" });
    expect(runtime.bodies.at(-1)).toContain("a hairstyle");
    session.input.end();
    expect(await session.finished).toBe(0);
  });

  it("refuses a result without `result` and a partial result that is not an object", async () => {
    const runtime = await start({ hostTools: true });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "host_tool_result", id: "x", content: [] });
    expect((await session.next({ type: "error", id: "x" }))["message"]).toContain("result");
    session.input.send({ type: "host_tool_update", id: "y", partialResult: "text" });
    await session.next({ type: "error", id: "y" });
    session.input.end();
    await session.finished;
  });

  it("names the tool the runtime refuses", async () => {
    const runtime = await start({ hostTools: true });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "set_host_tools", id: 7, tools: [{ ...LOOKUP, name: "command" }] });
    const refusal = await session.next({ type: "error", id: 7 });
    expect(refusal["message"]).toContain('"command"');
    session.input.end();
    await session.finished;
  });

  it("fails a call at once when the host's input ends before it answers", async () => {
    const runtime = await start({
      hostTools: true,
      fetcher: (body) => Promise.resolve(asks(body)),
    });
    const session = ndjson(runtime, ["--allow", "lookup"]);
    await session.next({ type: "ready" });
    session.input.send({ type: "set_host_tools", tools: [LOOKUP] });
    session.input.send({ type: "prompt", text: "define it" });
    await allowLookup(session);
    await session.next({ type: "host_tool_call", toolName: "lookup" });
    session.input.end();
    expect(await session.finished).toBe(0);
    expect(runtime.bodies.at(-1)).toContain("closed its input");
  });

  it("asks the caller before a host tool runs, and a denial never reaches the host", async () => {
    const runtime = await start({
      hostTools: true,
      fetcher: (body) => Promise.resolve(asks(body)),
    });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "set_host_tools", tools: [LOOKUP] });
    session.input.send({ type: "prompt", text: "define it" });
    const request = await session.next({ type: "approval_request", tool: "lookup" });
    session.input.send({
      type: "approval_answer",
      approvalId: request["approvalId"],
      choice: "deny",
    });
    await session.next({ type: "done" });
    expect(session.events.some((e) => e["type"] === "host_tool_call")).toBe(false);
    session.input.end();
    await session.finished;
  });
});
