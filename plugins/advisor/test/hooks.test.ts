import { expect, it } from "vitest";
import type { PluginHookTool, PluginTransformInput } from "sypi/sdk/hooks";
import type { PluginHostScope } from "sypi/sdk/host";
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
    hooks.handle("occ", { phase: "tool.before_effect", scope, batchId: "b", tool: call });
  const model = (instructions: string[] = ["base"]) =>
    hooks.handle("occ", { phase: "model.before_request", scope, requestId: "q", instructions });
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
  expect(await f.tool(write("src/auth/login.ts"))).toEqual({ status: "refused", reason: "policy" });
  const next = await f.model(["base"]);
  expect(next).toMatchObject({ status: "replaced" });
  const instructions = (next as { value: { instructions: string[] } }).value.instructions;
  expect(instructions[0]).toBe("base");
  expect(instructions[1]).toContain("src/auth/login.ts");
  expect(instructions[1]).toContain("advisor.consult");
  expect(await f.model()).toEqual({ status: "unchanged" });
  // Held once per run: the retry goes through, and so does the retry after a consult.
  expect(await f.tool(write("src/auth/login.ts"))).toEqual({ status: "unchanged" });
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

it("never fails a request: malformed input leaves it unchanged", async () => {
  const f = fixture(true);
  expect(await f.hooks.handle("occ", { phase: "tool.before_effect" } as never)).toEqual({
    status: "unchanged",
  });
});
