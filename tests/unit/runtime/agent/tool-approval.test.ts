import { afterEach, expect, it, vi } from "vitest";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import type {
  CommandToolExecutor,
  FileToolCall,
} from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import type { AdmittedSubmission } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import {
  setToolApproval,
  toolApprovalName,
} from "../../../../packages/runtime/src/agent/tool-approval.ts";
import { approvalDisplayAction } from "../../../../packages/runtime/src/commands/command-review.ts";

afterEach(() => setToolApproval([]));

const put: FileToolCall = {
  kind: "write",
  callId: "w1",
  path: "a.txt",
  mode: "create",
  expectedRevision: null,
  content: "hi\n",
};

function rig(tier: "write" | "exec" = "write") {
  const write = vi.fn<() => Promise<object>>(async () => ({
    status: "completed",
    operation: "write",
    mode: "create",
    revision: "r",
  }));
  const admitted = {
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
    admission: {
      scope: { submissionId: "s" },
      receipt: { queue: { enqueue: { references: {} } } },
      profile: { profile: { sections: { pluginConfiguration: { values: {} } } } },
    },
    tools: { write, writeTier: () => tier },
  } as unknown as AdmittedSubmission;
  return { write, admitted };
}

const executor = (answer: boolean) => {
  const decide = vi.fn<() => Promise<boolean>>(async () => answer);
  return {
    decide,
    executor: { decide, execute: vi.fn<() => void>() } as unknown as CommandToolExecutor,
  };
};

it("deny refuses the call and tells the model which setting did it", async () => {
  setToolApproval([{ glob: "write", mode: "deny" }]);
  const { write, admitted } = rig();
  const run = await executeFileToolBatch(admitted, [put]);
  expect(write).not.toHaveBeenCalled();
  expect(run.toolResults[0]?.result).toMatchObject({
    status: "denied",
    detail: expect.stringContaining("tools.approval"),
  });
});

it("ask prompts for a tool that would not ask, and runs it only when approved", async () => {
  setToolApproval([{ glob: "w*", mode: "ask" }]);
  const yes = executor(true);
  const approved = rig();
  const run = await executeFileToolBatch(approved.admitted, [put], undefined, yes.executor, "req");
  expect(yes.decide).toHaveBeenCalledOnce();
  expect(approved.write).toHaveBeenCalledOnce();
  expect(run.toolResults[0]?.result).toMatchObject({ status: "completed" });

  const no = executor(false);
  const refused = rig();
  const denied = await executeFileToolBatch(refused.admitted, [put], undefined, no.executor, "req");
  expect(refused.write).not.toHaveBeenCalled();
  expect(denied.toolResults[0]?.result).toMatchObject({ status: "denied" });

  // Nobody to ask: refused, never silently allowed.
  const unasked = rig();
  await executeFileToolBatch(unasked.admitted, [put]);
  expect(unasked.write).not.toHaveBeenCalled();
});

it("the most specific glob wins and a tie goes to the later entry", async () => {
  setToolApproval([
    { glob: "write", mode: "allow" },
    { glob: "*", mode: "deny" },
  ]);
  const first = rig();
  await executeFileToolBatch(first.admitted, [put]);
  expect(first.write).toHaveBeenCalledOnce();

  setToolApproval([
    { glob: "wr*", mode: "deny" },
    { glob: "*ite", mode: "allow" },
  ]);
  const tied = rig();
  await executeFileToolBatch(tied.admitted, [put]);
  expect(tied.write).toHaveBeenCalledOnce();
});

it("no rule changes nothing", async () => {
  const { write, admitted } = rig();
  const none = executor(false);
  await executeFileToolBatch(admitted, [put], undefined, none.executor, "req");
  expect(write).toHaveBeenCalledOnce();
  expect(none.decide).not.toHaveBeenCalled();
});

it("allow does not skip a refusal the call already has", async () => {
  setToolApproval([{ glob: "*", mode: "allow" }]);
  const stdin: FileToolCall = { ...put, path: "@jobs/j1/stdin" };
  const { write, admitted } = rig("exec");
  const no = executor(false);
  const run = await executeFileToolBatch(admitted, [stdin], undefined, no.executor, "req");
  expect(no.decide).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  expect(run.toolResults[0]?.result).toMatchObject({ status: "denied" });
});

it("names plugin and MCP tools so mcp.* and <package>.* globs reach them", () => {
  const mcp = {
    kind: "mcp-tool",
    callId: "m",
    arguments: {},
    binding: { alias: "mcp_x", entry: { provenance: { source: "github", name: "create_issue" } } },
  } as unknown as FileToolCall;
  const plugin = {
    kind: "mcp-tool",
    callId: "p",
    arguments: {},
    binding: { alias: "pkg__t", plugin: { key: { packageId: "pkg", contributionId: "t" } } },
  } as unknown as FileToolCall;
  expect(toolApprovalName(mcp)).toBe("mcp.github.create_issue");
  expect(toolApprovalName(plugin)).toBe("pkg.t");
});

it("asks with all of a call's arguments, and says so when an approval cannot hold them", async () => {
  setToolApproval([{ glob: "write", mode: "ask" }]);
  const askedFor = async (content: string) => {
    const decide = vi.fn<NonNullable<CommandToolExecutor["decide"]>>(async () => false);
    const asks = { decide, execute: vi.fn<() => void>() } as unknown as CommandToolExecutor;
    await executeFileToolBatch(rig().admitted, [{ ...put, content }], undefined, asks, "req");
    const call = decide.mock.calls[0]?.[0].call;
    if (call === undefined) throw new Error("nobody was asked");
    return approvalDisplayAction({
      executable: call.executable,
      argv: call.argv,
      cwd: "/work",
      environment: {},
    });
  };
  const whole = await askedFor(`${"line ".repeat(1000)}the end`);
  expect(JSON.stringify(whole["argv"])).toContain("the end");
  expect(whole["truncated"]).toBe(false);
  expect((await askedFor("line ".repeat(4000)))["truncated"]).toBe(true);
});
