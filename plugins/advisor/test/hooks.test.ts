import { expect, it } from "vitest";
import type { PluginHookTool, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { settings, type Settings } from "../src/config.ts";
import { Hooks } from "../src/hooks.ts";
import { Recorder } from "../src/summary.ts";

const scope = {
  sessionId: "session",
  runId: "run",
  runtimeId: "r",
  historyId: "h",
  profileId: "p",
  configRevision: "c",
  generation: "g",
  operationId: "o",
} as PluginHostScope;

function fixture(auto: boolean, config: Settings = settings({})) {
  const recorder = new Recorder();
  const hooks = new Hooks(recorder, async () => ({ auto, config }));
  const tool = (call: PluginHookTool) =>
    hooks.handle("occ", {
      phase: "tool.before_effect",
      scope,
      run: { kind: "root" },
      batchId: "b",
      tool: call,
    });
  let requests = 0;
  const model = (instructions: string[] = ["base"], requestId = `q${++requests}`) =>
    hooks.handle("occ", {
      phase: "model.before_request",
      scope,
      run: { kind: "root" },
      requestId,
      instructions,
    });
  return { recorder, hooks, tool, model };
}
const read = (path: string): PluginHookTool => ({
  kind: "read",
  callId: `c-${path}`,
  path,
  range: null,
});
const write = (path: string): PluginHookTool => ({
  kind: "write",
  callId: `c-${path}`,
  path,
  mode: "create",
  expectedRevision: null,
  content: "x",
});

it("records the conversation and the tool log but changes nothing while auto mode is off", async () => {
  const f = fixture(false);
  const messages: PluginTransformInput = {
    phase: "message.before_request",
    scope,
    run: { kind: "root" },
    messages: [{ id: "m1", role: "user", text: "fix the login" }],
  };
  expect(await f.hooks.handle("occ", messages)).toEqual({ status: "unchanged" });
  expect(await f.tool(write("src/auth/login.ts"))).toEqual({ status: "unchanged" });
  expect(await f.model()).toEqual({ status: "unchanged" });
  expect(f.recorder.lines("session")).toEqual([{ role: "user", text: "fix the login" }]);
  expect(f.recorder.run("session", "run").log).toEqual(["write src/auth/login.ts"]);
});

it("holds the first risky call until the advisor was consulted, then explains on the next request", async () => {
  const f = fixture(true);
  expect(await f.tool(write("src/auth/login.ts"))).toMatchObject({
    status: "refused",
    reason: "policy",
    message: expect.stringContaining("src/auth/login.ts"),
  });
  const next = await f.model(["base"]);
  expect(next).toMatchObject({ status: "replaced" });
  const instructions = (next as { status: "replaced"; value: { instructions: readonly string[] } })
    .value.instructions;
  expect(instructions[0]).toBe("base");
  expect(instructions[1]).toContain("src/auth/login.ts");
  expect(instructions[1]).toContain("advisor.consult");
  expect(await f.model()).toEqual({ status: "unchanged" });
  // Held once per run: the retry goes through, and so does the retry after a consult.
  expect(await f.tool(write("src/auth/login.ts"))).toEqual({ status: "unchanged" });
});

it("gives a request's nudge to both runs of its hook, and a later request none", async () => {
  const f = fixture(true);
  await f.tool(write("src/auth/login.ts"));
  const planned = await f.model(["base"], "r1");
  expect(planned).toMatchObject({ status: "replaced" });
  expect(await f.model(["base"], "r1")).toEqual(planned);
  expect(await f.model(["base"], "r2")).toEqual({ status: "unchanged" });
});

it("only reminds in nudge mode and stays quiet once the advisor was consulted this turn", async () => {
  const f = fixture(true, settings({ riskyEdits: "nudge" }));
  expect(await f.tool(write(".env"))).toEqual({ status: "unchanged" });
  expect(await f.model()).toMatchObject({ status: "replaced" });
  f.recorder.run("session", "run").consults = 1;
  expect(await f.tool(write(".env"))).toEqual({ status: "unchanged" });
  expect(await f.model()).toEqual({ status: "unchanged" });
});

it("asks for a consult after the configured number of tool calls, until the per-turn limit", async () => {
  const f = fixture(true, settings({ autoAfterToolCalls: 3, maxConsultsPerTurn: 1 }));
  await f.tool(read("a"));
  await f.tool(read("b"));
  expect(await f.model()).toEqual({ status: "unchanged" });
  await f.tool(read("c"));
  const asked = await f.model();
  expect(JSON.stringify(asked)).toContain("3 tool calls");
  const run = f.recorder.run("session", "run");
  run.consults = 1;
  run.sinceConsult = 0;
  for (const name of ["d", "e", "f", "g"]) await f.tool(read(name));
  expect(await f.model()).toEqual({ status: "unchanged" });
});

const call = (source: "mcp" | "plugin", alias: string): PluginHookTool => ({
  kind: "mcp-tool",
  callId: `c-${alias}`,
  source,
  owner: "o",
  alias,
  arguments: null,
  readOnly: false,
});

it("counts MCP and package tool calls toward the consult reminder, named by source and alias", async () => {
  const f = fixture(true, settings({ autoAfterToolCalls: 2, maxConsultsPerTurn: 1 }));
  await f.tool(call("mcp", "mcp_1"));
  await f.tool(call("plugin", "git__status"));
  expect(f.recorder.run("session", "run").log).toEqual([
    "mcp tool mcp_1",
    "plugin tool git__status",
  ]);
  expect(JSON.stringify(await f.model())).toContain("2 tool calls");
});

it("never fails a request: malformed input leaves it unchanged", async () => {
  const f = fixture(true);
  expect(await f.hooks.handle("occ", { phase: "tool.before_effect" } as never)).toEqual({
    status: "unchanged",
  });
});

const asks = (outcome: unknown) =>
  outcome !== null && typeof outcome === "object" && "value" in outcome
    ? (outcome as { value: { instructions: string[] } }).value.instructions.slice(1)
    : [];

it("cadence turn asks once at the start of each turn and leaves tool-call counting to the default", async () => {
  const f = fixture(true, settings({ cadence: "turn", autoAfterToolCalls: 1 }));
  await f.tool(read("a"));
  await f.tool(read("b"));
  const first = asks(await f.model());
  expect(first).toHaveLength(1);
  expect(first[0]).toContain("new turn");
  expect(await f.model()).toEqual({ status: "unchanged" });
  const control = fixture(true, settings({ autoAfterToolCalls: 1 }));
  expect(await control.model()).toEqual({ status: "unchanged" });
});

it("cadence every-n-turns asks on the first turn of each period only", async () => {
  const f = fixture(true, settings({ cadence: "every-n-turns", everyN: 2 }));
  const turn = async (runId: string) =>
    asks(
      await f.hooks.handle("occ", {
        phase: "model.before_request",
        scope: { ...scope, runId },
        run: { kind: "root" },
        requestId: "q",
        instructions: ["base"],
      }),
    ).length;
  expect([await turn("r1"), await turn("r2"), await turn("r3"), await turn("r4")]).toEqual([
    1, 0, 1, 0,
  ]);
});

it("drops a queued reminder once a consult answered it, unless eviction is off", async () => {
  for (const [evictStale, sent] of [
    [true, 0],
    [false, 1],
  ] as const) {
    const f = fixture(true, settings({ riskyEdits: "nudge", evictStale }));
    await f.tool(write(".env"));
    f.recorder.run("session", "run").consults = 1;
    expect(asks(await f.model())).toHaveLength(sent);
  }
});

it("adds at most maxNotes reminders per request and keeps the rest for the next", async () => {
  const f = fixture(true, settings({ cadence: "turn", riskyEdits: "nudge", maxNotes: 1 }));
  await f.tool(write(".env"));
  expect(asks(await f.model())).toHaveLength(1);
  expect(asks(await f.model())).toHaveLength(1);
  expect(await f.model()).toEqual({ status: "unchanged" });
  const wide = fixture(true, settings({ cadence: "turn", riskyEdits: "nudge", maxNotes: 2 }));
  await wide.tool(write(".env"));
  expect(asks(await wide.model())).toHaveLength(2);
});

it("rejects cadence and note settings outside their range", () => {
  expect(() => settings({ cadence: "never" })).toThrow(/cadence/u);
  expect(() => settings({ everyN: 0 })).toThrow(/everyN/u);
  expect(() => settings({ maxNotes: 9 })).toThrow(/maxNotes/u);
  expect(() => settings({ evictStale: "yes" })).toThrow(/evictStale/u);
});
