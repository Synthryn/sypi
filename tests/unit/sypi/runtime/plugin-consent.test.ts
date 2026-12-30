import { describe, expect, it } from "vitest";
import type { PluginApproval } from "../../../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createPluginConsent } from "../../../../apps/sypi/src/runtime/plugin-consent.ts";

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

function setup(highRisk = false) {
  let ask: ((value: PluginApproval) => void) | undefined;
  let frame: ((bytes: Uint8Array) => void) | undefined;
  const decided: unknown[][] = [];
  let changes = 0;
  let afterDecide: ((value: PluginApproval) => void) | undefined;
  const peer = {
    onPluginApproval: (listener: (value: PluginApproval) => void) => {
      ask = listener;
      return () => undefined;
    },
    decidePluginApproval: async (...args: unknown[]) => {
      decided.push(args);
      afterDecide?.(args[0] as PluginApproval);
    },
    getPluginApprovalOffers: async () => ({
      persistentUnavailableReason: null,
      offers: [{ id: "workspace", scope: { kind: "workspace" }, highRisk }],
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
    afterDecide: (hook: (value: PluginApproval) => void) => void (afterDecide = hook),
    ask: (value: PluginApproval) => ask?.(value),
    notice: (method: string, params: object) =>
      frame?.(encodeRpcNotification(method, params as never)),
  };
}

describe("package consent requests", () => {
  it("writes out hidden characters in what a tool is called with", () => {
    const { consent, ask } = setup();
    ask(approval("h1", "delegate-tool", false, { task: "safe\u202Etxt.exe" }));
    const shown = consent.waiting()["h1"]?.arguments ?? "";
    expect(shown).toContain("task: safe");
    expect(shown).not.toContain("\u202E");
  });

  it("says a plain tool run still asks about its changes, but not when the card shows the change", () => {
    const { consent, ask } = setup();
    ask(approval("t1"));
    ask(approval("t2", "notebook.edit", true, { path: "a.ipynb", action: "insert", newText: "x" }));
    expect(consent.waiting()["t1"]?.runsTool).toBe(true);
    expect(consent.waiting()["t2"]?.runsTool).toBeUndefined();
  });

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

  it("leaves out nothing else a tool is called with beside a change", () => {
    const { consent, ask } = setup();
    const change = { path: "a.ts", newText: "x" };
    ask(approval("c1", "t", true, { ...change, kind: "delete", force: true }));
    expect(consent.waiting()["c1"]?.diff?.patch.split("\n")[0]).toBe(
      "--- a.ts · kind delete · force true",
    );
    // Too much for the header: the card lists every argument, the change among them.
    const command = `make check && ${"echo ok && ".repeat(8)}rm -rf build`;
    for (const extra of [{ command }, { steps: [{ run: "rm -rf build" }] }]) {
      const id = Object.keys(extra).join("");
      ask(approval(id, "t", true, { ...change, ...extra }));
      const detail = consent.waiting()[id];
      expect(detail?.diff).toBeUndefined();
      expect(detail?.arguments).toContain("rm -rf build");
      expect(detail?.arguments).toContain("newText: x");
    }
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

  it("says that a write replaces text it does not show, and names the version it replaces", () => {
    const { consent, ask } = setup();
    const digest = "d".repeat(64);
    const write = (id: string, change: object) =>
      ask({
        ...approval(id),
        operation: JSON.stringify({ kind: "workspace.write", path: "big.txt", ...change }),
      });
    // The runtime leaves the old text out when the file is large.
    write("large", { expectedDigest: digest, newText: "x" });
    write("new", { expectedDigest: null, newText: "x" });
    write("known", { expectedDigest: digest, oldText: "y", newText: "x" });
    ask(approval("tool", "t", true, { path: "a.ts", newText: "x", expectedRevision: 7 }));
    const { large, new: created, known, tool } = consent.waiting();
    expect(large?.diff).toMatchObject({ added: 1, removed: 0 });
    expect(large?.unshown).toContain("replaces what is there now");
    expect(large?.unshown).toContain(`expectedDigest: ${digest}`);
    expect(created?.unshown).toBeUndefined();
    expect(known?.unshown).toBeUndefined();
    expect(tool?.unshown).toContain("expectedRevision: 7");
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
    expect(detail?.tool).toBe("subagents.delegate-tool");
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

  it("allow for the session redraws the dock when the runtime resolved the first request before the twins were released", async () => {
    const { consent, ask, changes, afterDecide, notice } = setup();
    ask(approval("a1"));
    ask(approval("a2"));
    // The runtime reports a1 resolved while the answer is still in flight.
    afterDecide((value) => {
      if (value.approvalId === "a1")
        notice("runtime.plugin.approval.resolved", { approval: value });
    });
    await consent.answer("a1", "session");
    const before = changes();
    expect(consent.waiting()).toEqual({});
    // Dropping a2 told the dock; the later resolved notice for a2 finds nothing left to drop.
    notice("runtime.plugin.approval.resolved", { approval: { approvalId: "a2" } });
    expect(changes()).toBe(before);
    expect(changes()).toBeGreaterThanOrEqual(4);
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

  it("allow for the session covers every URL of a network destination and method, not another method", async () => {
    const { consent, ask } = setup();
    const request = (id: string, method: string, path: string): PluginApproval => {
      const base = approval(id) as unknown as { selector: object; operation: string };
      return {
        ...base,
        operation: JSON.stringify({
          kind: "network.request",
          destinationId: "gitlab-get",
          destinationRevision: "r1",
          method,
          url: `https://gitlab.test/api/v4/projects/acme%2Fweb/${path}`,
        }),
        selector: {
          ...base.selector,
          capability: "network.request",
          targetId: "network.request",
          destinationId: "gitlab-get",
          revision: `r1:${method}`,
        },
      } as unknown as PluginApproval;
    };
    ask(request("n1", "GET", "merge_requests/12"));
    await consent.answer("n1", "session");
    for (const [id, path] of [
      ["n2", "merge_requests/12/notes"],
      ["n3", "pipelines/9001/jobs"],
      ["n4", "issues?state=opened"],
    ] as const) {
      ask(request(id, "GET", path));
      expect(consent.owns(id)).toBe(false);
    }
    ask(request("n5", "POST", "merge_requests/12/notes"));
    expect(consent.owns("n5")).toBe(true);
  });

  it("a high-risk lasting offer is refused, sending the person to the full client", async () => {
    const { consent, ask, decided } = setup(true);
    ask(approval("a1"));
    expect(await consent.answer("a1", "always")).toEqual({
      ok: false,
      reason: "a lasting permission for this needs confirming in the full client",
    });
    expect(decided).toEqual([]);
    expect(consent.owns("a1")).toBe(true);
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

it("says in one line what each task of a parallel call will do, keeping the full arguments", () => {
  const { consent, ask } = setup();
  ask(
    approval("t1", "delegate-tool", false, {
      tasks: [
        { role: "scout", task: "Find the greeting\nthen read every caller" },
        { role: "planner", task: "Plan the rename" },
      ],
    }),
  );
  const lines = consent.waiting()["t1"]?.arguments.split("\n") ?? [];
  expect(lines.slice(0, 2)).toEqual([
    "task 1: scout: Find the greeting",
    "task 2: planner: Plan the rename",
  ]);
  expect(lines.join("\n")).toContain("then read every caller");
});

it("writes out characters a task line would hide", () => {
  const { consent, ask } = setup();
  ask(
    approval("t2", "delegate-tool", false, {
      tasks: [{ role: "scout", task: "Read the notes\u{E0041}\u202E" }],
    }),
  );
  const first = consent.waiting()["t2"]?.arguments.split("\n")[0] ?? "";
  expect(first).toContain("task 1: scout: Read the notes");
  expect(first).not.toMatch(/[\u{E0041}\u202E]/u);
});
