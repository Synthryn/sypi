import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { fixture } from "../plugins/request-transforms.fixture.ts";
import type { SelectedModelTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import type { CommandToolExecutor } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { createToolSurface } from "../../../../packages/runtime/src/agent/nested-surface.ts";
import type { Journal } from "../../../../packages/runtime/src/storage/journal.ts";

const caller = { origin: "local:codemode", packageId: "codemode" };
/** A plugin tool as the run selects it, enough for the surface to list and match it. */
const pluginTool = (alias: string, origin: string, packageId: string): SelectedModelTool => {
  const entry = {
    descriptor: {
      name: alias,
      description: `${alias} tool`,
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      } as ControlObject,
    },
  };
  return {
    alias,
    plugin: { key: { origin, packageId, contributionId: alias } },
    entry,
    catalogue: { entries: [entry] },
    execution: {},
    authorizeInvocation: () => true,
    invoke: async () => ({ status: "completed", output: null }),
  } as unknown as SelectedModelTool;
};
const surface = (
  over: {
    hooks?: Parameters<typeof fixture>[0];
    commands?: CommandToolExecutor;
    tools?: SelectedModelTool[];
  } = {},
) => {
  const run = fixture(over.hooks ?? []);
  return {
    run,
    surface: createToolSurface({
      admitted: run.admitted,
      journal: undefined as unknown as Journal,
      mcpTools: over.tools ?? [],
      commandExecutor: over.commands,
    }),
  };
};
const call = (
  s: ReturnType<typeof surface>["surface"],
  name: string,
  args: unknown,
  callId = "parent::1",
  signal = new AbortController().signal,
) => s.call({ caller, name, argumentsJson: JSON.stringify(args), callId, signal });

it("offers the run's tools to a program, never the calling package's own", async () => {
  const { surface: s } = surface({
    tools: [
      pluginTool("codemode__run", caller.origin, caller.packageId),
      pluginTool("notes__add", "local:notes", "notes"),
    ],
  });
  const seen = await s.catalog(caller);
  expect(seen.selected).toBe(true);
  const names = seen.tools.map((tool) => tool.name);
  expect(names).toContain("read");
  expect(names).toContain("notes__add");
  expect(names).not.toContain("codemode__run");
  expect(
    JSON.parse(seen.tools.find((tool) => tool.name === "read")?.schema ?? "null"),
  ).toMatchObject({ type: "object", properties: { path: { type: "string" } } });
  // Another package asking sees the first one's tool, and is not "selected".
  const other = await s.catalog({ origin: "local:notes", packageId: "notes" });
  expect(other.selected).toBe(true);
  expect(other.tools.map((tool) => tool.name)).toContain("codemode__run");
});

it("is not selected when the package's tool is not part of the run", async () => {
  const { surface: s } = surface();
  expect((await s.catalog(caller)).selected).toBe(false);
});

it("runs a core call exactly as the model's own call runs, and hands back its result", async () => {
  const { surface: s, run } = surface();
  expect(await call(s, "read", { path: "a.txt" })).toMatchObject({
    status: "completed",
    text: expect.stringContaining('"operation":"read"'),
  });
  expect(run.reads).toEqual([{ callId: "parent::1", path: "a.txt" }]);
});

it("refuses its caller's own tools (no recursion), unknown tools and arguments that do not fit", async () => {
  const { surface: s, run } = surface({
    tools: [pluginTool("codemode__run", caller.origin, caller.packageId)],
  });
  expect(await call(s, "codemode__run", {})).toMatchObject({
    status: "invalid",
    text: expect.stringContaining("not available"),
  });
  expect(await call(s, "nope", {})).toMatchObject({ status: "invalid" });
  expect(await call(s, "read", { path: 1 })).toMatchObject({
    status: "invalid",
    text: expect.stringContaining("do not fit"),
  });
  expect(run.reads).toEqual([]);
});

it("sends a call through the same request hooks as a direct call: a refusal is a denial and nothing runs", async () => {
  const refuse = {
    id: "plan",
    phase: "tool.before_effect",
    handle: () => ({ status: "refused", reason: "policy" }),
  };
  const { surface: s, run } = surface({ hooks: [refuse] });
  expect(await call(s, "read", { path: "a.txt" })).toMatchObject({ status: "denied" });
  expect(run.reads).toEqual([]);
  expect(run.invoked).toEqual(["plan"]);
});

it("sends a command through the run's approval: a person's denial is a denial and nothing ran", async () => {
  let asked = 0;
  const commands: CommandToolExecutor = {
    execute: async () => (asked++, { status: "denied", reason: "policy" }),
  };
  const { surface: s } = surface({ commands });
  expect(
    await call(s, "command", {
      executable: "touch",
      argv: ["x"],
      cwd: ".",
      why: "test",
      background: null,
    }),
  ).toEqual({ status: "denied", text: "Not allowed (policy)" });
  expect(asked).toBe(1);
  // Without a command executor the run does not offer the tool at all.
  const bare = surface();
  expect((await bare.surface.catalog(caller)).tools.map((tool) => tool.name)).not.toContain(
    "command",
  );
  expect(
    await call(bare.surface, "command", { executable: "touch", argv: [], cwd: ".", why: "t" }),
  ).toMatchObject({ status: "invalid" });
});

it("reports a stopped call as cancelled", async () => {
  const stop = new AbortController();
  stop.abort();
  const { surface: s, run } = surface();
  expect(await call(s, "read", { path: "a.txt" }, "parent::1", stop.signal)).toMatchObject({
    status: "cancelled",
  });
  expect(run.reads).toEqual([]);
});
