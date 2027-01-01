import { describe, expect, it } from "vitest";
import { AgentInbox } from "../../../../../packages/runtime/src/addresses/kinds-session.ts";
import {
  AddressError,
  type AddressRun,
} from "../../../../../packages/runtime/src/addresses/types.ts";
import type { RuntimeContext } from "../../../../../packages/runtime/src/service/application/context.ts";
import { installAddresses } from "../../../../../packages/runtime/src/service/application/addresses.ts";

/** One child snapshot: started by `parentSession`'s run, running in its own session `childSession`. */
const snapshot = (
  runId: string,
  parentSession: string,
  childSession: string,
  lifecycle = "running",
) => ({
  child: { execution: { runId, profileId: "p" }, identity: { sessionId: childSession } },
  parent: { execution: { runId: `top-${parentSession}` }, identity: { sessionId: parentSession } },
  role: { label: "Worker", credentialReference: "c", modelReference: "m" },
  lifecycle,
  outcome: null,
  result: null,
});

// The real addresses port of the runtime, over a held-children table with two unrelated trees.
function runtimeOver(
  ended: ReturnType<typeof snapshot>[] = [],
  privateWork: [string, string][] = [],
) {
  const inbox = new AgentInbox();
  const all = [
    snapshot("a", "s1", "sa"),
    snapshot("b", "s1", "sb"),
    snapshot("x", "s2", "sx"),
    ...ended,
  ];
  const ctx = {
    childSnapshots: new Map(all.map((s) => [s.child.execution.runId, s])),
    childWork: { retargetable: () => undefined },
    childProgress: new Map(),
    privateWork: new Map(privateWork),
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

describe("the finished agents a run may read", () => {
  it("leave out those of another window's private session", async () => {
    const ended = [snapshot("h", "s3", "sh", "terminal"), snapshot("o", "s1", "so", "terminal")];
    const { runtime } = runtimeOver(
      ended,
      ["s3", "sh", "h"].map((id) => [id, "s3"]),
    );
    const listed = (session: string) => runtime.read(asChild("r", session, "top"), "@history");
    expect(await listed("s1")).toMatch(/\bo\b/u);
    expect(await listed("s1")).not.toMatch(/\bh\b/u);
    expect(await listed("s3")).toMatch(/\bh\b/u);
    await expect(runtime.read(asChild("r", "s1", "top"), "@history/h")).rejects.toThrow(
      "no such transcript",
    );
  });
});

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
