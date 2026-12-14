import { describe, expect, it } from "vitest";
import { AgentInbox } from "../../../../../packages/runtime/src/addresses/kinds-session.ts";
import {
  AddressError,
  type AddressRun,
} from "../../../../../packages/runtime/src/addresses/types.ts";
import type { RuntimeContext } from "../../../../../packages/runtime/src/service/application/context.ts";
import { installAddresses } from "../../../../../packages/runtime/src/service/application/addresses.ts";

/** One child snapshot: started by `parentSession`'s run, running in its own session `childSession`. */
const snapshot = (runId: string, parentSession: string, childSession: string) => ({
  child: { execution: { runId, profileId: "p" }, identity: { sessionId: childSession } },
  parent: { execution: { runId: `top-${parentSession}` }, identity: { sessionId: parentSession } },
  role: { label: "Worker", credentialReference: "c", modelReference: "m" },
  lifecycle: "running",
  outcome: null,
  result: null,
});

// The real addresses port of the runtime, over a held-children table with two unrelated trees.
function runtimeOver() {
  const inbox = new AgentInbox();
  const all = [snapshot("a", "s1", "sa"), snapshot("b", "s1", "sb"), snapshot("x", "s2", "sx")];
  const ctx = {
    childSnapshots: new Map(all.map((s) => [s.child.execution.runId, s])),
    childWork: { retargetable: () => undefined },
    childProgress: new Map(),
    providers: [],
    profileCatalog: {
      resolve: () => ({
        sections: {
          pluginConfiguration: {
            values: {
              hostPackages: [{ origin: "local", packageId: "subagents", enabled: true }],
            },
          },
        },
      }),
    },
    options: {
      pluginManagement: {
        list: () => ({
          packages: [
            {
              enabled: true,
              binding: { manifest: { identity: { origin: "local", id: "subagents" } } },
            },
          ],
        }),
      },
    },
    runTools: { jobs: {}, addresses: { inbox, replyPerMinute: 6 } },
    stateDirectory: "/nonexistent",
    workspaceDirectory: "/nonexistent",
  } as unknown as RuntimeContext;
  installAddresses(ctx);
  const runtime = ctx.runTools.addresses.runtime;
  if (runtime === undefined) throw new Error("installAddresses did not install the runtime");
  return { runtime, inbox };
}

const asChild = (runId: string, sessionId: string, parentRunId: string): AddressRun =>
  ({
    sessionKey: sessionId,
    sessionId,
    runId,
    parentRunId,
    profileId: "p",
    writes: true,
  }) as unknown as AddressRun;

describe("sibling messages through the runtime's own scoping", () => {
  it("reach a sibling of the same tree", async () => {
    const { runtime, inbox } = runtimeOver();
    const receipt = await runtime.write(asChild("a", "sa", "top-s1"), "@agents/b", "hi", "create");
    expect(receipt).toMatch(/^delivered to b/u);
    expect(inbox.read("b")).toMatchObject([{ from: "a", text: "hi" }]);
  });

  it("never reach an agent started by another session, even though it is held", async () => {
    const { runtime, inbox } = runtimeOver();
    await expect(
      runtime.write(asChild("a", "sa", "top-s1"), "@agents/x", "hi", "create"),
    ).rejects.toBeInstanceOf(AddressError);
    await expect(
      runtime.write(asChild("x", "sx", "top-s2"), "@agents/a", "hi", "create"),
    ).rejects.toBeInstanceOf(AddressError);
    expect(inbox.read("x")).toEqual([]);
    expect(inbox.read("a")).toEqual([]);
  });
});
