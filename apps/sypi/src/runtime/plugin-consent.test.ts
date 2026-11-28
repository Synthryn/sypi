import { describe, expect, it } from "vitest";
import type { PluginApproval } from "../../../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createPluginConsent } from "./plugin-consent.ts";

const approval = (
  id: string,
  toolId = "delegate-tool",
  everyCall = false,
  args: object = { role: "scout", task: "Find the greeting" },
): PluginApproval =>
  ({
    approvalId: id,
    binding: `binding-${id}`,
    occurrenceId: `occ-${id}`,
    actionId: "tool.invoke",
    actionRevision: "1",
    operation: JSON.stringify({
      kind: "tool.invoke",
      toolId,
      revision: "r1",
      description: "Spawn and await one role child",
      arguments: args,
      ...(everyCall ? { everyCall: true } : {}),
    }),
    execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
    selector: {
      family: "plugin",
      origin: "local:subagents",
      packageId: "subagents",
      digest: "d",
      capability: "tool.invoke",
      namespace: "ns",
      targetId: toolId,
      destinationId: "none",
      revision: "r1",
    },
  }) as unknown as PluginApproval;

function setup() {
  let ask: ((value: PluginApproval) => void) | undefined;
  let frame: ((bytes: Uint8Array) => void) | undefined;
  const decided: unknown[][] = [];
  let changes = 0;
  const peer = {
    onPluginApproval: (listener: (value: PluginApproval) => void) => {
      ask = listener;
      return () => undefined;
    },
    decidePluginApproval: async (...args: unknown[]) => void decided.push(args),
    getPluginApprovalOffers: async () => ({
      persistentUnavailableReason: null,
      offers: [{ id: "workspace", scope: { kind: "workspace" }, highRisk: false }],
    }),
  };
  const consent = createPluginConsent({
    connection: {
      onFrame: (listener: (bytes: Uint8Array) => void) => {
        frame = listener;
        return () => undefined;
      },
    },
    peer: peer as never,
    sessionId: () => "s1",
    changed: () => void (changes += 1),
  });
  return {
    consent,
    decided,
    changes: () => changes,
    ask: (value: PluginApproval) => ask?.(value),
    notice: (method: string, params: object) =>
      frame?.(encodeRpcNotification(method, params as never)),
  };
}

describe("package consent requests", () => {
  it("shows a tool call's oldText and newText as the diff of the change, named by path and place", () => {
    const { consent, ask } = setup();
    ask(
      approval("c1", "notebook.edit", true, {
        path: "a.ipynb",
        action: "replace",
        index: 2,
        oldText: "x = 1\nprint(x)",
        newText: "x = 2\nprint(x)",
        expectedRevision: "sha256:abc",
      }),
    );
    const change = consent.waiting()["c1"]?.diff;
    expect(change).toMatchObject({ added: 1, removed: 1, truncated: false });
    const lines = change?.patch.split("\n") ?? [];
    expect(lines[0]).toBe("--- a.ipynb · action replace · index 2");
    expect(lines.slice(3)).toEqual(["-x = 1", "+x = 2", " print(x)"]);
    ask(
      approval("c2", "notebook.edit", true, { path: "a.ipynb", action: "insert", newText: "new" }),
    );
    expect(consent.waiting()["c2"]?.diff?.patch.split("\n").slice(3)).toEqual(["+new"]);
  });

  it("shows a file write effect as the diff of the file it replaces, named by its path", () => {
    const { consent, ask } = setup();
    ask({
      ...approval("w1"),
      operation: JSON.stringify({
        kind: "workspace.write",
        path: "AGENTS.md",
        expectedDigest: "d".repeat(64),
        oldText: "keep\nold line",
        newText: "keep\nnew line",
      }),
      selector: {
        ...approval("w1").selector,
        capability: "workspace.write",
        targetId: "AGENTS.md",
      },
    });
    const detail = consent.waiting()["w1"];
    expect(detail?.tool).toBe("subagents: AGENTS.md");
    expect(detail?.arguments).toBe("path: AGENTS.md");
    expect(detail?.diff?.patch.split("\n").slice(0, 1)).toEqual(["--- AGENTS.md"]);
    expect(detail?.diff?.patch.split("\n").slice(3)).toEqual([" keep", "-old line", "+new line"]);
  });

  it("carries the folders a write creates as a field, not a raw key line", () => {
    const { consent, ask } = setup();
    ask({
      ...approval("w2"),
      operation: JSON.stringify({
        kind: "workspace.write",
        path: ".sypi/a.md",
        expectedDigest: null,
        newText: "x",
        createsFolders: [".sypi/"],
      }),
    });
    const detail = consent.waiting()["w2"];
    expect(detail?.createsFolders).toEqual([".sypi/"]);
    expect(detail?.arguments).toBe("path: .sypi/a.md");
  });

  it("shows no diff when the arguments state no change", () => {
    const { consent, ask } = setup();
    ask(approval("c1"));
    ask(approval("c2", "t", true, { oldText: "same", newText: "same" }));
    expect(consent.waiting()["c1"]?.diff).toBeUndefined();
    expect(consent.waiting()["c2"]?.diff).toBeUndefined();
  });

  it("holds a request and describes the tool, its description and its arguments", () => {
    const { consent, ask, changes } = setup();
    ask(approval("a1"));
    expect(changes()).toBe(1);
    const detail = consent.waiting()["a1"];
    expect(detail?.tool).toBe("subagents: delegate-tool");
    expect(detail?.arguments.split("\n")).toEqual(["role: scout", "task: Find the greeting"]);
    expect(detail?.session).toBe(true);
    expect(consent.owns("a1")).toBe(true);
  });

  it("allow once and deny answer the runtime and release the request", async () => {
    const { consent, ask, decided } = setup();
    ask(approval("a1"));
    ask(approval("a2"));
    expect(await consent.answer("a1", "once")).toEqual({ ok: true });
    expect(await consent.answer("a2", "deny")).toEqual({ ok: true });
    expect(decided.map(([, decision]) => decision)).toEqual(["allow-once", "deny"]);
    expect(Object.keys(consent.waiting())).toEqual([]);
    expect(await consent.answer("a1", "once")).toMatchObject({ ok: false });
  });

  it("allow for the session also lets through the twins already waiting, but not other tools", async () => {
    const { consent, ask, decided } = setup();
    ask(approval("a1"));
    ask(approval("a2"));
    ask(approval("a3", "other-tool"));
    await consent.answer("a1", "session");
    expect(Object.keys(consent.waiting())).toEqual(["a3"]);
    expect(decided.map(([value]) => (value as PluginApproval).approvalId)).toEqual(["a1", "a2"]);
  });

  it("allow for the session lets the same capability through unasked, and still asks about another tool", async () => {
    const { consent, ask, decided } = setup();
    ask(approval("a1"));
    await consent.answer("a1", "session");
    ask(approval("a2"));
    expect(consent.owns("a2")).toBe(false);
    expect(
      decided.map(([value, decision]) => [(value as PluginApproval).approvalId, decision]),
    ).toEqual([
      ["a1", "allow-once"],
      ["a2", "allow-once"],
    ]);
    ask(approval("a3", "other-tool"));
    expect(consent.owns("a3")).toBe(true);
  });

  it("always allow takes the workspace offer, and a request the runtime ended is withdrawn", async () => {
    const { consent, ask, decided, notice } = setup();
    ask(approval("a1"));
    await consent.answer("a1", "always");
    expect(decided[0]?.[1]).toBe("always-workspace");
    ask(approval("a2"));
    notice("runtime.plugin.approval.resolved", { approval: { approvalId: "a2" } });
    expect(consent.owns("a2")).toBe(false);
  });

  it("an every-call tool shows its arguments, offers no session or lasting grant and asks each time", async () => {
    const { consent, ask, decided } = setup();
    ask(approval("a1", "eval.run", true));
    const detail = consent.waiting()["a1"];
    expect(detail?.arguments.split("\n")).toEqual(["role: scout", "task: Find the greeting"]);
    expect(detail?.session).toBeUndefined();
    expect(detail?.everyCall).toBe(true);
    expect(await consent.answer("a1", "always")).toMatchObject({ ok: false });
    expect(decided).toEqual([]);
    await consent.answer("a1", "session");
    ask(approval("a2", "eval.run", true));
    expect(consent.owns("a2")).toBe(true);
    expect(decided.map(([, decision]) => decision)).toEqual(["allow-once"]);
  });

  it("an earlier session grant for the same tool does not cover an every-call request", async () => {
    const { consent, ask } = setup();
    ask(approval("a1", "eval.run"));
    await consent.answer("a1", "session");
    ask(approval("a2", "eval.run", true));
    expect(consent.owns("a2")).toBe(true);
  });
});
