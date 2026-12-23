import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { io, ndjson, run, start } from "./harness.ts";
import { eventually } from "../../../helpers/eventually.ts";

describe("sypi --print limits", () => {
  it("--max-time stops a run that has not finished and exits 1", async () => {
    const runtime = await start();
    const streams = io();
    // The test fires the limit once the model is asked: a short real one races the run's start-up.
    const timers = vi.spyOn(globalThis, "setTimeout");
    const done = run(runtime, ["--print", "hang forever", "--max-time", "3600"], streams);
    await eventually(() => expect(runtime.bodies).not.toHaveLength(0));
    const limit = timers.mock.calls.find(([, ms]) => ms === 3_600_000);
    timers.mockRestore();
    expect(limit).toBeDefined();
    limit?.[0]();
    expect(await done).toBe(1);
    expect(streams.err).toContain("--max-time 3600s");
  }, 30_000);

  it("--max-time leaves a run that ends in time alone", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["--print", "hello", "--max-time", "3600"], streams)).toBe(0);
    expect(streams.out).toBe("answer 1\n");
  }, 30_000);
});

describe("sypi --mode ndjson protocol 1", () => {
  it("asks the caller about a critical command even under --allow command", async () => {
    const runtime = await start({
      command: ["/bin/sh", "-c", "dd if=/dev/zero of=/dev/null bs=1 count=1; touch crit.txt"],
    });
    const session = ndjson(runtime, ["--allow", "command"]);
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", text: "please run it" });
    const request = await session.next({ type: "approval_request" });
    expect(request["critical"]).toBe("writes directly to a device");
    session.input.send({
      type: "approval_answer",
      approvalId: request["approvalId"],
      choice: "deny",
    });
    await session.next({ type: "done" });
    session.input.end();
    await session.finished;
    expect(existsSync(join(runtime.workspace, "crit.txt"))).toBe(false);
  }, 60_000);
  it("lists the protocol and every command in the ready frame", async () => {
    const runtime = await start();
    const session = ndjson(runtime);
    const ready = await session.next({ type: "ready" });
    expect(ready).toMatchObject({ protocol: 1, protocols: [1] });
    expect(ready["commands"]).toEqual(
      expect.arrayContaining([
        "prompt",
        "steer",
        "follow_up",
        "abort",
        "abort_and_prompt",
        "get_state",
        "get_messages",
        "set_model",
        "set_thinking",
        "compact",
        "new_session",
        "list_sessions",
        "switch_session",
        "fork_session",
      ]),
    );
    session.input.end();
    expect(await session.finished).toBe(0);
  }, 30_000);

  it("answers each query command with the request id, and an unknown one with an error carrying it", async () => {
    const runtime = await start();
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    for (const [id, type] of [
      ["a", "get_state"],
      [2, "get_messages"],
      ["c", "get_models"],
      ["d", "list_sessions"],
      ["e", "new_session"],
    ] as const) {
      session.input.send({ type, id });
      await session.next({ type: "response", id, command: type });
    }
    session.input.send({ type: "get_state", id: "s" });
    expect(await session.next({ type: "response", id: "s" })).toMatchObject({
      running: false,
      sessionId: expect.any(String),
    });
    session.input.send({ type: "frobnicate", id: "u1" });
    await session.next({ type: "error", id: "u1" });
    expect(session.events).toContainEqual({
      type: "error",
      id: "u1",
      message: 'unknown or malformed message "frobnicate"',
    });
    // The control: without an id the error has none, and a bad id is refused.
    session.input.send({ type: "frobnicate" });
    session.input.send({ type: "get_state", id: { nested: true } });
    await session.next({ type: "error", message: "id must be a string or a number" });
    session.input.end();
    expect(await session.finished).toBe(0);
  }, 60_000);

  it("runs a follow_up when idle and refuses steer when no run is active", async () => {
    const runtime = await start();
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "steer", id: "st", text: "turn left" });
    await session.next({ type: "error", id: "st" });
    session.input.send({ type: "follow_up", id: "fu", text: "hello" });
    await session.next({ type: "response", id: "fu", command: "follow_up" });
    await session.next({ type: "done", ok: true });
    session.input.end();
    expect(await session.finished).toBe(0);
    expect(
      session.events
        .filter((e) => e["type"] === "text")
        .map((e) => e["text"])
        .join(""),
    ).toContain("answer 1");
  }, 60_000);

  it("refuses prompt during a run, queues steer, and abort_and_prompt continues with the new message", async () => {
    const runtime = await start();
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", id: "p1", text: "please run it" });
    await session.next({ type: "approval_request" });
    session.input.send({ type: "prompt", id: "p2", text: "again" });
    await session.next({ type: "error", id: "p2" });
    session.input.send({ type: "steer", id: "s1", text: "use caution" });
    await session.next({ type: "response", id: "s1", command: "steer" });
    session.input.send({ type: "abort_and_prompt", id: "ap", text: "never mind" });
    await session.next({ type: "response", id: "ap", command: "abort_and_prompt" });
    // The runs the abort leaves behind may be reported as one `done`, so the test waits for the
    // new message to reach the model and for the session to go idle, not for a count of `done`s.
    await eventually(() => expect(runtime.bodies.some((b) => b.includes("never mind"))).toBe(true));
    session.input.end();
    expect(await session.finished).toBe(0);
    const dones = session.events.filter((e) => e["type"] === "done");
    expect(dones[0]).toMatchObject({ ok: false });
    // Runs that go back to back share one `done`, so the reply to the new message is looked for
    // after the stopped run's refused tool call, not after the first `done`.
    const stopped = session.events.findIndex(
      (e) => e["type"] === "tool_finished" && e["status"] === "failed",
    );
    expect(stopped).toBeGreaterThan(-1);
    const after = session.events.slice(stopped);
    expect(
      after
        .filter((e) => e["type"] === "text")
        .map((e) => e["text"])
        .join(""),
    ).toContain("All done.");
  }, 90_000);
});
