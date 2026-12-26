import { expect, it } from "vitest";
import {
  isPluginHookInput,
  isPluginHookOutput,
  MAX_HOOK_ARGUMENT_CHARS,
} from "../../../packages/protocol/src/plugin-hooks-contract.ts";

const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};
const root = { kind: "root" } as const;
const mcpTool = (extra: Record<string, unknown> = {}) => ({
  kind: "mcp-tool",
  callId: "call",
  source: "mcp",
  owner: "server-digest",
  alias: "mcp_1",
  arguments: { path: "a" },
  readOnly: false,
  ...extra,
});
const before = (tool: unknown) => ({
  phase: "tool.before_effect",
  scope,
  run: root,
  batchId: "batch",
  tool,
});

it("MCP and plugin calls reach hooks with source, alias, arguments and a read-only flag, but cannot be replaced", () => {
  for (const tool of [
    mcpTool(),
    mcpTool({ source: "plugin", owner: "plan", alias: "plan__submit", readOnly: true }),
    mcpTool({ arguments: null }),
  ]) {
    const call = before(tool);
    expect(isPluginHookInput(call)).toBe(true);
    expect(isPluginHookOutput(call, { status: "refused", reason: "policy" })).toBe(true);
    expect(isPluginHookOutput(call, { status: "unchanged" })).toBe(true);
    // Not even an identical replacement: the arguments a hook saw were redacted.
    expect(isPluginHookOutput(call, { status: "replaced", value: { tool } })).toBe(false);
    expect(
      isPluginHookOutput(call, {
        status: "replaced",
        value: { tool: { kind: "read", callId: "call", path: "file", range: null } },
      }),
    ).toBe(false);
  }
});

it("an MCP call that is not well formed, or whose arguments are too large, is never delivered", () => {
  for (const bad of [
    mcpTool({ source: "other" }),
    mcpTool({ readOnly: "yes" }),
    mcpTool({ alias: "" }),
    mcpTool({ arguments: [] }),
    mcpTool({ arguments: { text: "x".repeat(MAX_HOOK_ARGUMENT_CHARS) } }),
    mcpTool({ extra: 1 }),
  ])
    expect(isPluginHookInput(before(bad))).toBe(false);
});

it("request hooks carry the run scope: the user's run, or a child with its owning contribution", () => {
  const owner = { origin: "local", packageId: "memory", contributionId: "reflect" };
  const model = { phase: "model.before_request", scope, requestId: "q", instructions: [] };
  expect(isPluginHookInput({ ...model, run: root })).toBe(true);
  expect(
    isPluginHookInput({ ...model, run: { kind: "child", rootSessionId: "root", owner } }),
  ).toBe(true);
  expect(isPluginHookInput(model)).toBe(false);
  expect(
    isPluginHookInput({
      ...before(mcpTool()),
      run: { kind: "child", rootSessionId: "root", owner },
    }),
  ).toBe(true);
  for (const run of [
    { kind: "child" },
    { kind: "child", rootSessionId: "root", owner: { ...owner, packageId: "" } },
    { kind: "child", rootSessionId: "root", owner: { ...owner, extra: "x" } },
    { kind: "root", owner },
    { kind: "grandchild", owner },
  ])
    expect(isPluginHookInput({ ...model, run })).toBe(false);
});
