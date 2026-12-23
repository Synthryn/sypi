import { describe, expect, it } from "vitest";
import { ok, TOOLS } from "./helpers.ts";
import { runSandboxed } from "../src/sandbox.ts";

const base = {
  tools: TOOLS,
  timeoutMs: 60_000,
  maxToolCalls: 10,
  maxOutputBytes: 2000,
  concurrency: 4,
};
const go = (code: string, over: Partial<Parameters<typeof runSandboxed>[0]> = {}) =>
  runSandboxed({
    ...base,
    code,
    signal: new AbortController().signal,
    callTool: async (name, input) => ok({ name, input }),
    ...over,
  });

describe("the sandbox thread", () => {
  it("runs a program with tool calls across the thread boundary", async () => {
    const outcome = await go(
      `const r = await Promise.all([1, 2].map((value) => tools.echo({ value }))); return r.map((x) => x.input.value)`,
    );
    expect(outcome).toMatchObject({ ok: true, result: "[1,2]" });
    expect(outcome.calls).toHaveLength(2);
  });

  it("ends a regular expression that never returns, which no cooperative check could", async () => {
    const outcome = await go(`return /(a+)+$/.test("a".repeat(45) + "b")`, { timeoutMs: 400 });
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "limit",
      message: expect.stringContaining("time limit"),
    });
  });

  it("ends a runaway allocation without taking the process down", async () => {
    // Split strings fill the heap ceiling several times faster than filled arrays.
    const outcome = await go(
      `const keep = []; while (true) keep.push("x".repeat(1000000).split(""))`,
    );
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "limit",
      message: "The program used too much memory",
    });
  });

  it("stops on cancellation and never lets the program see a late answer", async () => {
    const stop = new AbortController();
    let called = 0;
    const slow = new Promise(() => {});
    const pending = go(`await tools.echo({ value: 1 }); return "unreachable"`, {
      signal: stop.signal,
      callTool: async () => {
        called++;
        stop.abort();
        await slow;
        return ok(1);
      },
    });
    const outcome = await pending;
    expect(called).toBe(1);
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "execution-failure",
      message: expect.stringContaining("cancelled"),
    });
  });

  it("refuses to start when already cancelled", async () => {
    const stop = new AbortController();
    stop.abort();
    expect((await go(`return 1`, { signal: stop.signal })).diagnostics[0]?.message).toContain(
      "cancelled",
    );
  });

  it("turns a host call that throws into a failed call the program can catch", async () => {
    const outcome = await go(
      `try { await tools.echo({ value: 1 }) } catch (e) { return e.message }`,
      {
        callTool: () => Promise.reject(new Error("pipe closed")),
      },
    );
    expect(JSON.parse(outcome.result)).toContain("The call could not be made");
  });

  it("is not reachable from the program: process, require and globalThis are refused by name", async () => {
    for (const code of [
      `return typeof process`,
      `return typeof require`,
      `return typeof globalThis`,
      `return Object.keys(this)`,
    ]) {
      const outcome = await go(code);
      expect(outcome.ok).toBe(false);
      expect(outcome.diagnostics[0]?.kind).toBe("unsupported-syntax");
    }
  });
});
