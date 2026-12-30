import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Checkpoints } from "../src/checkpoints.ts";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";
import { Context } from "../src/context.ts";
import { Hooks } from "../src/hooks.ts";
import { sandbox, settings } from "./helpers.ts";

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

function app(files: Record<string, string>, config: unknown = null) {
  const box = sandbox(files);
  boxes.push(box);
  const panels: { children: Node[]; fallback: string }[] = [];
  const delivered: { kind: string; text?: string; label?: string }[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const delivery = (
        params["effect"] as { delivery?: { view: never; kind: string; text?: string } }
      ).delivery;
      if (delivery?.kind === "notification")
        delivered.push({
          kind: "notice",
          ...(delivery.text === undefined ? {} : { text: delivery.text }),
        });
      else if (delivery) {
        const shown = delivery.view as { root: { text?: string } };
        if (shown.root.text !== undefined) {
          delivered.push({ kind: "status", label: shown.root.text });
          return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
        }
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
    {
      view: { registrationId: "r", revision: "v1" },
      notice: { registrationId: "n", revision: "v1" },
      status: { registrationId: "s", revision: "v1" },
    },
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
    delivered,
    settled: () => consumer.settled("occ", scope()),
    command: (which: "rewind" | "undo" | "redo" | "checkpoints") =>
      consumer.command("occ", scope(), which),
    texts: () =>
      flat(panels.at(-1)?.children ?? []).flatMap((n) =>
        n.kind === "text" ? [[n.nodeId, n.text] as const] : [],
      ),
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

  it("/changes lists the last turn's files with line counts", async () => {
    const t = app({ "a.txt": "one\n" });
    t.box.agentWrites("run-1", "a.txt", "one\ntwo\n", undefined, "add a line");
    await t.command("checkpoints");
    expect(t.latest().fallback).toContain("Files changed in turn #1: 1 (+1 -0)");
    expect(t.latest().fallback).toContain("- a.txt");
  });

  it("a settled run delivers the Files changed card and the status count", async () => {
    const t = app({ "a.txt": "one\n" });
    t.box.agentWrites("panel-run", "a.txt", "uno\n", undefined, "translate");
    await t.settled();
    expect(t.delivered).toEqual([
      { kind: "notice", text: expect.stringContaining("Files changed in turn #1: 1 (+1 -1)") },
      { kind: "status", label: "+1 -1" },
    ]);
  });

  it("the card is off with changesCard false", async () => {
    const t = app({ "a.txt": "one\n" }, { changesCard: false });
    t.box.agentWrites("panel-run", "a.txt", "uno\n");
    await t.settled();
    expect(t.delivered.map((item) => item.kind)).toEqual(["status"]);
  });

  it("rewinding puts the turn's prompt back in the message box; /undo does only when asked", async () => {
    const t = app({ "a.txt": "one\n" });
    t.box.agentWrites("run-1", "a.txt", "two\n", undefined, "fix");
    t.box.agentWrites("run-2", "a.txt", "three\n", undefined, "again");
    await t.command("rewind");
    await t.press("w:2");
    expect(t.buttons()).toContain("client:insert:payload:freed");
    expect(t.texts()).toContainEqual(["payload:freed", expect.any(String)]);
    await t.command("undo");
    expect(t.buttons()).not.toContain("client:insert:payload:freed");
    t.nextConfig({ editPromptOnUndo: true });
    await t.command("redo");
    await t.command("undo");
    expect(t.buttons()).toContain("client:insert:payload:freed");
  });
});

describe("the agent after an undo", () => {
  it("is told which files changed, for every request of the next run only", async () => {
    const t = app({ "a.txt": "one\n" });
    t.box.agentWrites("r1", "a.txt", "two\n");
    await t.command("undo");
    // Each request is served by a new process: the plugin may be parked or restarted in between.
    const told = async (runId: string) => {
      const checkpoints = new Checkpoints(t.box.workspace, join(t.box.root, "data"));
      const hooks = new Hooks(checkpoints, new Context(checkpoints.store.directory), async () =>
        settings(),
      );
      const outcome = await hooks.handle("occ", {
        phase: "model.before_request",
        scope: { sessionId: "session", runId },
        run: { kind: "root" },
        instructions: [],
      } as never);
      return JSON.stringify(outcome).includes("checkpoints: a.txt");
    };
    expect([await told("next"), await told("next"), await told("later")]).toEqual([
      true,
      true,
      false,
    ]);
  });
});
