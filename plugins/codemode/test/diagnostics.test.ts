import { describe, expect, it } from "vitest";
import { ok, run, value, TOOLS } from "./helpers.ts";
import { runProgram } from "../src/execute.ts";

const denyEcho = (name: string) =>
  name === "echo"
    ? ({ status: "denied", text: "policy" } as const)
    : ({ status: "failed", text: "disk on fire" } as const);

describe("diagnostics are data", () => {
  it("reports a parse error with its position", async () => {
    const outcome = await run(`const a = 1;\nconst = ;`);
    expect(outcome).toMatchObject({ ok: false, result: "" });
    expect(outcome.diagnostics[0]).toMatchObject({ kind: "parse", line: 2 });
  });

  it("names the closest tools for an unknown tool and never calls anything", async () => {
    const outcome = await run(`return await tools.ech({ value: 1 })`);
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "unknown-tool",
      tool: "ech",
      hint: expect.stringContaining("tools.echo"),
    });
    expect(outcome.calls).toEqual([]);
  });

  it("tells a program with nothing close to search the catalog", async () => {
    const outcome = await run(`return await tools.zzz()`);
    expect(outcome.diagnostics[0]?.hint).toContain("$codemode.search");
  });

  it("refuses input the schema rejects before the call is made, and lets the program catch it", async () => {
    let called = 0;
    const handler = () => (called++, ok(1));
    const bad = await run(`await tools.echo({ value: "x" })`, handler);
    expect(bad.diagnostics[0]).toMatchObject({
      kind: "invalid-input",
      tool: "echo",
      message: expect.stringContaining("input.value must be number"),
    });
    expect(
      await value(`try { await tools.echo({}) } catch (e) { return e.message }`, handler),
    ).toContain("input.value is required");
    expect(called).toBe(0);
  });

  it("refuses function arguments as invalid input", async () => {
    expect((await run(`await tools.echo({ value: () => 1 })`)).diagnostics[0]).toMatchObject({
      kind: "invalid-input",
      message: expect.stringContaining("function"),
    });
  });

  it("reports a failed call with its tool, and a denied one as a catchable error", async () => {
    const uncaught = await run(`await tools.fail({})`, denyEcho);
    expect(uncaught.diagnostics[0]).toMatchObject({
      kind: "execution-failure",
      tool: "fail",
      message: expect.stringContaining("disk on fire"),
    });
    expect(uncaught.calls).toMatchObject([{ tool: "fail", status: "failed" }]);
    expect(
      await value(
        `try { await tools.echo({ value: 1 }) } catch (e) { return [e.name, e.status, e.tool, e.message] }`,
        denyEcho,
      ),
    ).toEqual(["ToolError", "denied", "echo", "echo: the call was not allowed"]);
  });

  it("reports an uncaught throw, an unawaited failed call and non-JSON tool data", async () => {
    expect((await run(`throw new Error("nope")`)).diagnostics[0]).toMatchObject({
      kind: "execution-failure",
      message: "Error: nope",
    });
    expect((await run(`throw "text"`)).diagnostics[0]?.kind).toBe("execution-failure");
    const unawaited = await run(`tools.fail({}); return 1`, () => ({
      status: "failed",
      text: "late",
    }));
    expect(unawaited.diagnostics[0]).toMatchObject({
      kind: "execution-failure",
      message: expect.stringContaining("never awaited"),
    });
    expect(
      (
        await run(`return await tools.echo({ value: 1 })`, () => ({
          status: "completed",
          text: "not json",
        }))
      ).diagnostics[0],
    ).toMatchObject({ kind: "invalid-output", tool: "echo" });
  });

  it("surfaces logs and calls even when the program fails", async () => {
    const outcome = await run(
      `console.log("before"); await tools.echo({ value: 1 }); throw new Error("after")`,
    );
    expect(outcome.logs).toEqual(["before"]);
    expect(outcome.calls).toMatchObject([{ tool: "echo", status: "completed" }]);
  });
});

describe("limits", () => {
  it("stops at the tool-call limit", async () => {
    const outcome = await run(
      `for (let i = 0; i < 5; i++) await tools.echo({ value: i })`,
      undefined,
      { maxToolCalls: 3 },
    );
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "limit",
      message: expect.stringContaining("more than 3 tool calls"),
    });
    expect(outcome.calls).toHaveLength(3);
  });

  it("stops a result over the byte limit and shows how it begins", async () => {
    const outcome = await run(`return "y".repeat(500)`, undefined, { maxOutputBytes: 100 });
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "limit",
      hint: expect.stringContaining('"yyyy'),
    });
  });

  it("interrupts a busy loop at the deadline, even one that only awaits", async () => {
    const hot = await run(`while (true) {}`, undefined, { deadline: Date.now() + 100 });
    expect(hot.diagnostics[0]).toMatchObject({ kind: "limit" });
    const calls = await run(`while (true) await tools.echo({ value: 1 })`, undefined, {
      deadline: Date.now() + 100,
      maxToolCalls: 1e9,
    });
    expect(calls.diagnostics[0]?.kind).toBe("limit");
  });

  it("interrupts on cancellation at the next yield", async () => {
    let stop = false;
    setTimeout(() => (stop = true), 30);
    const outcome = await run(`while (true) {}`, undefined, { cancelled: () => stop });
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "execution-failure",
      message: expect.stringContaining("cancelled"),
    });
  });

  it("waits for started calls before it ends, and caps how many run at once", async () => {
    let active = 0,
      peak = 0,
      done = 0;
    const handler = async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      done++;
      return ok(1);
    };
    const outcome = await run(
      `[1,2,3,4,5,6].forEach((value) => { tools.echo({ value }) }); return "returned"`,
      handler,
      { concurrency: 2 },
    );
    expect(outcome.ok).toBe(true);
    expect(done).toBe(6);
    expect(peak).toBe(2);
  });

  it("does not let a promise that never settles hold the run past its deadline", async () => {
    const outcome = await run(
      `(async () => { await new Promise(() => {}) })(); return 1`,
      undefined,
      { deadline: Date.now() + 80 },
    );
    expect(outcome.diagnostics[0]?.kind).toBe("limit");
  });

  it("has the declared tools only", () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual(["echo", "files__list", "fail"]);
    return expect(
      runProgram({
        code: "return 1",
        tools: [],
        deadline: Date.now() + 1000,
        cancelled: () => false,
        maxToolCalls: 1,
        maxOutputBytes: 100,
        callTool: async () => ok(1),
      }),
    ).resolves.toMatchObject({ ok: true });
  });
});
