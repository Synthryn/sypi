import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import {
  call,
  hostTool,
  modelReply,
  object,
  result,
  startHost,
  toolNames,
  type Frame,
} from "./host-tools-run.fixture.ts";

// A program that connects offers tools to the model; only that connection hears and answers calls.

const SET = "client.hosttools.set";
const RESULT = "client.hosttools.result";
const CALL = "runtime.hosttools.call";
const CANCEL = "runtime.hosttools.cancel";
const text = (value: string) => [{ type: "text", text: value }];
const named = (frames: Frame[], method: string) => frames.filter((f) => f.method === method);
const calls = (frames: Frame[]) => named(frames, CALL);
const callOf = async (frames: Frame[]) => {
  await eventually(() => expect(calls(frames)).toHaveLength(1));
  return calls(frames)[0]?.params ?? {};
};
const scripted = (name: string) => (n: number) => modelReply(n === 1 ? name : undefined);

it("a model call reaches only the declaring connection, beside the MCP tools, and its result returns to the model", async () => {
  const h = await startHost(scripted("host_lookup"));
  try {
    expect(result(await call(h.host, SET, { tools: [hostTool("host_lookup")] }))).toEqual({
      toolNames: ["host_lookup"],
      owner: expect.any(String),
    });
    await h.submit("use it");
    const params = await callOf(h.hostFrames);
    // `toolCallId` is the id the model gave the call (modelReply's call_id), not the runtime's `callId`.
    expect(params).toMatchObject({ name: "host_lookup", arguments: {}, toolCallId: "model-call" });
    expect(params["callId"]).not.toBe("model-call");
    expect(toolNames(h.requests[0] ?? "")).toEqual(
      expect.arrayContaining(["host_lookup", "mcp_lookup"]),
    );
    // A second connection neither hears the call nor can answer it.
    expect(calls(h.otherFrames)).toEqual([]);
    expect(
      await call(h.other, RESULT, { callId: params["callId"], content: text("stolen") }),
    ).toMatchObject({
      error: { message: expect.stringContaining("belongs to another connection") },
    });
    const answer = { callId: params["callId"], content: text("host-answer") };
    expect(result(await call(h.host, RESULT, answer))).toEqual({ settled: true });
    await eventually(() => expect(h.requests).toHaveLength(2));
    expect(h.requests[1]).toContain("host-answer");
    expect(h.requests[1]).not.toContain("stolen");
    // A repeated result finds nothing waiting.
    expect(result(await call(h.host, RESULT, answer))).toEqual({ settled: false });
  } finally {
    await h.close();
  }
}, 30_000);

it("a turn abort sends one cancel to the host and ignores its late result", async () => {
  const h = await startHost((n, _body, signal) =>
    n === 1
      ? modelReply("host_lookup")
      : new Promise<Response>((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true }),
        ),
  );
  try {
    await call(h.host, SET, { tools: [hostTool("host_lookup")] });
    await h.submit("use it");
    const params = await callOf(h.hostFrames);
    const stop = object(result(await call(h.host, "client.runtime.open", {}))["activeStop"]);
    const { status: _status, ...target } = stop;
    await call(h.host, "client.session.stop", target);
    await eventually(() => expect(named(h.hostFrames, CANCEL)).toHaveLength(1));
    expect(named(h.hostFrames, CANCEL)[0]?.params).toEqual({ callId: params["callId"] });
    expect(
      result(await call(h.host, RESULT, { callId: params["callId"], content: text("late") })),
    ).toEqual({ settled: false });
    expect(named(h.hostFrames, CANCEL)).toHaveLength(1);
    expect(named(h.otherFrames, CANCEL)).toEqual([]);
    // Frames are ordered per connection: after this reply, any cancel sent to `other` has arrived.
    result(await call(h.other, "client.runtime.open", {}));
    expect(named(h.otherFrames, CANCEL)).toEqual([]);
    expect(calls(h.otherFrames)).toEqual([]);
  } finally {
    await h.close();
  }
}, 30_000);

it("closing the host connection mid-call fails the call at once as an error the model reads", async () => {
  const h = await startHost(scripted("host_lookup"));
  try {
    await call(h.host, SET, { tools: [hostTool("host_lookup")] });
    await h.submit("use it");
    await callOf(h.hostFrames);
    await h.host.close();
    await eventually(() => expect(h.requests).toHaveLength(2));
    expect(h.requests[1]).toContain("the program that provided this tool is no longer connected");
  } finally {
    await h.close();
  }
}, 30_000);

it("refuses a bad tool list with a message naming the tool and registers nothing", async () => {
  const h = await startHost((_n) => modelReply(undefined));
  try {
    const refused = async (tools: unknown) => {
      const reply = await call(h.host, SET, { tools } as never);
      if (reply.kind !== "response" || !("error" in reply)) throw new Error("expected a refusal");
      return reply.error.message;
    };
    expect(await refused([hostTool("read")])).toContain('"read"');
    // Every tool of the model's own table is reserved, not just the file tools.
    for (const name of ["ask", "todo", "wait", "glob", "har", "workspace_search"])
      expect(await refused([hostTool(name)])).toContain(`"${name}"`);
    for (const name of ["mcp_notes_0123", "pkg__tool", "search_mcp_tools"])
      expect(await refused([hostTool(name)])).toContain(`"${name}"`);
    const leaky = { ...hostTool("leaky"), description: "uses synthetic-key to log in" };
    expect(await refused([leaky])).toContain('"leaky" declaration contains a selected credential');
    expect(await refused([hostTool("same"), hostTool("same")])).toContain('"same"');
    expect(
      await refused([
        { ...hostTool("big"), parameters: { type: "object", x: "y".repeat(17_000) } },
      ]),
    ).toContain('"big"');
    expect(await refused(Array.from({ length: 65 }, (_, i) => hostTool(`t${i}`)))).toContain("64");
    await h.submit("hello");
    await eventually(() => expect(h.requests).toHaveLength(1));
    expect(toolNames(h.requests[0] ?? "")).not.toContain("same");
    expect(toolNames(h.requests[0] ?? "")).not.toContain("t0");
  } finally {
    await h.close();
  }
}, 30_000);

it("names each connection's tools with its own owner token", async () => {
  const h = await startHost((_n) => modelReply(undefined));
  try {
    const owner = async (connection: typeof h.host) =>
      result(await call(connection, SET, { tools: [hostTool("shared_name")] }))["owner"];
    const [first, second] = [await owner(h.host), await owner(h.other)];
    expect(first).toEqual(expect.any(String));
    expect(second).toEqual(expect.any(String));
    expect(first).not.toBe(second);
  } finally {
    await h.close();
  }
}, 30_000);

it("a new list replaces the connection's earlier one", async () => {
  const h = await startHost((_n) => modelReply(undefined));
  try {
    await call(h.host, SET, { tools: [hostTool("first_tool")] });
    await call(h.host, SET, { tools: [hostTool("second_tool")] });
    await h.submit("hello");
    await eventually(() => expect(h.requests).toHaveLength(1));
    const names = toolNames(h.requests[0] ?? "");
    expect(names).toContain("second_tool");
    expect(names).not.toContain("first_tool");
  } finally {
    await h.close();
  }
}, 30_000);

it("a queued run keeps the tools it was admitted with when the host later replaces them", async () => {
  const held = gate<void>();
  const h = await startHost(async (n) => {
    if (n === 1) await held.promise;
    return modelReply(undefined);
  });
  try {
    await call(h.host, SET, { tools: [hostTool("admitted_tool")] });
    await h.submit("first");
    await eventually(() => expect(h.requests).toHaveLength(1));
    await h.submit("second");
    await call(h.host, SET, { tools: [hostTool("replaced_tool")] });
    held.resolve();
    await eventually(() => expect(h.requests).toHaveLength(2));
    const names = toolNames(h.requests[1] ?? "");
    expect(names).toContain("admitted_tool");
    expect(names).not.toContain("replaced_tool");
  } finally {
    held.resolve();
    await h.close();
  }
}, 30_000);

it("a queued run whose host has disconnected fails the call at once with the reason", async () => {
  const held = gate<void>();
  const h = await startHost(async (n) => {
    if (n === 1) await held.promise;
    return modelReply(n === 2 ? "admitted_tool" : undefined);
  });
  try {
    await call(h.host, SET, { tools: [hostTool("admitted_tool")] });
    await h.submit("first");
    await eventually(() => expect(h.requests).toHaveLength(1));
    await h.submit("second");
    await h.host.close();
    held.resolve();
    await eventually(() => expect(h.requests).toHaveLength(3));
    expect(h.requests[2]).toContain("the program that provided this tool is no longer connected");
  } finally {
    held.resolve();
    await h.close();
  }
}, 30_000);

it("a resumed queue row never picks up tools a live connection offers now", async () => {
  const held = gate<void>();
  const h = await startHost(async (n) => {
    if (n === 1) await held.promise;
    return modelReply(undefined);
  }, false);
  try {
    await h.submit("first");
    await eventually(() => expect(h.requests).toHaveLength(1));
    await h.submit("queued");
    const target = object(result(await call(h.host, "client.runtime.open", {}))["activeStop"]);
    const { status: _status, ...stop } = target;
    await call(h.host, "client.session.stop", stop);
    held.resolve();
    await h.reopen();
    // The program that now offers a tool did not exist when the row was queued.
    await call(h.host, SET, { tools: [hostTool("live_tool")] });
    const rows = result(await call(h.host, "client.queue.snapshot", {}))["rows"] as ControlObject[];
    const row = rows.find((r) => object(r["scope"])["submissionId"] === "host-tools-queued");
    if (!row) throw new Error("queued row missing after restart");
    const before = h.requests.length;
    result(
      await call(h.host, "client.queue.resume", {
        scope: row["scope"],
        expectedVersion: row["version"],
      }),
    );
    await eventually(() => expect(h.requests.length).toBeGreaterThan(before));
    expect(toolNames(h.requests[before] ?? "")).not.toContain("live_tool");
  } finally {
    held.resolve();
    await h.close();
  }
}, 30_000);
