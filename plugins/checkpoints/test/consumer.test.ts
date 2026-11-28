import { afterEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";
import { sandbox } from "./helpers.ts";

const boxes: ReturnType<typeof sandbox>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "checkpoints" },
} as unknown as PluginHostInstance;

const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A consumer over a fake host: settings come from `config`, published panels are collected. */
function app(files: Record<string, string>, config: unknown = null) {
  const box = sandbox(files);
  boxes.push(box);
  const panels: { children: Node[]; fallback: string }[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const delivery = (params["effect"] as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as { root: { children: Node[] }; fallback: { text: string } };
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    { registrationId: "r", revision: "v1" },
    box.checkpoints,
  );
  const scope = () =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: "panel-run",
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  return {
    box,
    panels,
    command: (which: "rewind" | "undo" | "redo") => consumer.command("occ", scope(), which),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    latest: () => panels.at(-1) as { children: Node[]; fallback: string },
    buttons: () =>
      flat(panels.at(-1)?.children ?? []).flatMap((n) => (n.kind === "button" ? [n.nodeId] : [])),
    diffs: () =>
      flat(panels.at(-1)?.children ?? []).flatMap((n) =>
        n.kind === "text" && n.text.startsWith("@@") ? [n.text] : [],
      ),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

describe("commands and panel", () => {
  it("/rewind lists the turn; /undo reverts it and says what it did; /redo brings it back", async () => {
    const t = app({ "a.txt": "one\n" });
    t.box.agentWrites("r1", "a.txt", "two\n");
    await t.command("rewind");
    expect(t.buttons()).toContain("u:1");
    await t.command("undo");
    expect(t.box.read("a.txt")).toBe("one\n");
    expect(t.latest().fallback).toBe("Turn #1: Restored 1 file: a.txt.");
    expect(t.buttons()).toEqual(expect.arrayContaining(["r:1", "rf:1:0"]));
    await t.command("redo");
    expect(t.box.read("a.txt")).toBe("two\n");
    expect(t.latest().fallback).toBe("Redid 1 file: a.txt.");
  });

  it("says so when there is nothing to undo or redo", async () => {
    const t = app({});
    await t.command("undo");
    expect(t.latest().fallback).toBe("Nothing to undo.");
    await t.command("redo");
    expect(t.latest().fallback).toBe("Nothing to redo.");
  });

  it("a button restores one file; another restores the turn", async () => {
    const t = app({ "a.txt": "a0\n", "b.txt": "b0\n" });
    t.box.agentWrites("r1", "a.txt", "a1\n");
    t.box.agentWrites("r1", "b.txt", "b1\n");
    await t.command("rewind");
    await t.press("uf:1:0");
    expect([t.box.read("a.txt"), t.box.read("b.txt")]).toEqual(["a0\n", "b1\n"]);
    await t.press("u:1");
    expect(t.box.read("b.txt")).toBe("b0\n");
  });

  it("asks before overwriting a file changed since, then does only what was agreed", async () => {
    const t = app({ "a.txt": "a0\n" });
    t.box.agentWrites("r1", "a.txt", "a1\n");
    await t.command("rewind");
    t.box.settle();
    t.box.put("a.txt", "mine\n");
    await t.press("u:1");
    expect(t.box.read("a.txt")).toBe("mine\n");
    expect(t.buttons()).toEqual(expect.arrayContaining(["force", "cancel"]));
    await t.press("cancel");
    expect([t.box.read("a.txt"), t.buttons().includes("force")]).toEqual(["mine\n", false]);
    await t.press("u:1");
    await t.press("force");
    expect(t.box.read("a.txt")).toBe("a0\n");
    expect(t.buttons()).not.toContain("force");
  });

  it("/undo meeting a changed file waits for the panel's answer instead of writing", async () => {
    const t = app({ "a.txt": "a0\n" });
    t.box.agentWrites("r1", "a.txt", "a1\n");
    t.box.settle();
    t.box.put("a.txt", "mine\n");
    await t.command("undo");
    expect(t.box.read("a.txt")).toBe("mine\n");
    await t.press("force");
    expect(t.box.read("a.txt")).toBe("a0\n");
  });

  it("rewinds to before a chosen turn, undoing the later ones first", async () => {
    const t = app({ "a.txt": "a0\n" });
    t.box.agentWrites("r1", "a.txt", "a1\n");
    t.box.agentWrites("r2", "a.txt", "a2\n");
    t.box.agentWrites("r3", "a.txt", "a3\n");
    await t.command("rewind");
    await t.press("w:2");
    expect(t.box.read("a.txt")).toBe("a1\n");
  });

  it("Refresh draws what the agent has changed since the panel was drawn", async () => {
    const t = app({ "a.txt": "a0\n" });
    await t.command("rewind");
    expect(t.buttons()).not.toContain("u:1");
    t.box.agentWrites("r1", "a.txt", "a1\n");
    await t.press("refresh");
    expect(t.buttons()).toContain("u:1");
  });

  it("an action for a turn that is gone changes nothing", async () => {
    const t = app({ "a.txt": "a0\n" });
    await t.press("u:9");
    expect(t.latest().fallback).toBe("That action is no longer available.");
  });

  it("follows the package settings: diffLines and the git hint", async () => {
    const t = app({ "a.txt": Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n") + "\n" });
    t.box.agentWrites(
      "r1",
      "a.txt",
      Array.from({ length: 30 }, (_, i) => `m${i}`).join("\n") + "\n",
    );
    await t.command("rewind");
    const full = t.diffs()[0]?.split("\n").length;
    t.nextConfig({ diffLines: 12 });
    await t.command("rewind");
    expect([full, t.diffs()[0]?.split("\n").length]).toEqual([61, 13]);
  });

  it("surfaces an invalid setting instead of guessing", async () => {
    const t = app({}, { maxTurns: -1 });
    await expect(t.command("rewind")).rejects.toThrow(/maxTurns/);
  });
});
