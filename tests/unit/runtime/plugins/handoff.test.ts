import { describe, expect, it, vi } from "vitest";
import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import type { RuntimeChildWork } from "../../../../packages/runtime/src/sessions/child-work.ts";
import {
  PluginChildBackend,
  type ChildDelegationResult,
} from "../../../../packages/runtime/src/plugins/child-service.ts";
import type {
  CommandOwner,
  PluginCommandDispatcher,
} from "../../../../packages/runtime/src/plugins/dispatch.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";
import { handoffTool } from "../../../../packages/runtime/src/plugins/handoff.ts";
import type { PluginInvocationResult } from "../../../../packages/runtime/src/plugins/process-host.ts";

const owner = { profileId: "p" } as unknown as CommandOwner;
const caller = { origin: "local:sypi-research", packageId: "research" };
const record = (contributionId: string, packageId = "research") => ({
  registrationId: `reg-${contributionId}`,
  revision: "r1",
  descriptor: { kind: "tool" as const },
  key: { origin: caller.origin, packageId, contributionId },
});
function dispatcher(result: PluginInvocationResult) {
  const invokeTool = vi.fn<() => Promise<PluginInvocationResult>>(async () => result);
  const fake = {
    discover: () => [
      record("other"),
      record("research.report", "elsewhere"),
      record("research.report"),
    ],
    invokeTool,
  } as unknown as PluginCommandDispatcher;
  return { fake, invokeTool };
}
const run = (fake: PluginCommandDispatcher, tool = "research.report") =>
  handoffTool({
    dispatcher: fake,
    caller,
    tool,
    input: { question: "why" },
    owner,
    runId: "run-1",
    signal: new AbortController().signal,
  });

describe("handing a command off to the package's own tool", () => {
  it("invokes the package's tool in the admitted run and returns its text", async () => {
    const { fake, invokeTool } = dispatcher({
      status: "completed",
      output: { text: "report", sources: 2 },
    });
    await expect(run(fake)).resolves.toBe("report");
    expect(invokeTool).toHaveBeenCalledWith(
      { registrationId: "reg-research.report", expectedRevision: "r1" },
      { question: "why" },
      owner,
      "run-1",
      expect.any(AbortSignal),
    );
  });

  it("refuses a tool the package does not offer, and says why a failed call failed", async () => {
    const { fake } = dispatcher({ status: "failed", reason: "no roles" });
    await expect(run(fake, "missing")).rejects.toThrow("not available");
    await expect(run(fake)).rejects.toThrow("failed: no roles");
  });

  it("never returns more than the transcript keeps", async () => {
    const { fake } = dispatcher({ status: "completed", output: { text: "x".repeat(20000) } });
    expect((await run(fake)).length).toBe(16384);
  });
});

describe("child.delegate with a tool", () => {
  it("reaches the command's handoff callback with the tool and its input", async () => {
    const backend = new PluginChildBackend();
    backend.bind({} as RuntimeChildWork, {} as never);
    const delegate = vi.fn<(request: unknown) => Promise<ChildDelegationResult>>(async () => ({
      value: { status: "started" } as PluginHostJson,
      retirement: "quiescent" as const,
      completed: true,
    }));
    backend.bindCommand("op", delegate);
    const slot = await backend.prepare(
      { kind: "child.delegate", parentRunId: "run", tool: "research.report", input: { q: "a" } },
      {
        occurrence: {
          purpose: "invocation",
          runId: "run",
          operationId: "op",
          contributionId: "research",
          instance: { instanceId: "i" },
        },
        assertCurrent: () => {},
        signal: new AbortController().signal,
      } as unknown as EffectBackendContext,
    );
    await expect(slot.dispatch()).resolves.toEqual({ status: "started" });
    expect(delegate.mock.calls[0]?.[0]).toEqual({ tool: "research.report", input: { q: "a" } });
  });
});
