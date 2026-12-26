import { afterEach, describe, expect, it } from "vitest";
import type { ContextBlock } from "../../../../../packages/protocol/src/session-catalog.ts";
import {
  CONTEXT_OPEN,
  contextViewerFeature,
} from "../../../../../apps/sypi/src/features/context-viewer/index.tsx";
import type {
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type {
  PruneAsk,
  PruneOutcome,
} from "../../../../../apps/sypi/src/runtime/context-control.ts";
import { mountFeature } from "../testing.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const block = (id: string, turn: string, over: Partial<ContextBlock> = {}): ContextBlock => ({
  id,
  kind: "user",
  turn,
  label: `text ${id}`,
  bytes: 40,
  tokens: 10,
  droppable: true,
  dropped: false,
  ...over,
});

class FakeBlocks {
  blocks: ContextBlock[] = [
    block("1", "a"),
    block("2", "a", { kind: "assistant", tokens: 30 }),
    block("3", "b", { kind: "tool-result", label: "run_command", tokens: 5, droppable: false }),
    block("3:attachments", "b", { kind: "attachments", label: "", tokens: 100, droppable: false }),
    block("4", "c", { droppable: false }),
  ];
  readonly dropped: string[] = [];
  result: ControlResult = { ok: true };
  list = () => Promise.resolve(this.blocks);
  drop = (turn: string): Promise<ControlResult> => {
    if (!this.result.ok) return Promise.resolve(this.result);
    this.dropped.push(turn);
    this.blocks = this.blocks.map((item) =>
      item.turn === turn ? { ...item, dropped: true } : item,
    );
    return Promise.resolve(this.result);
  };
}

class FakePrune {
  readonly calls: { request: PruneAsk; dryRun: boolean }[] = [];
  held: string[] = [];
  keepLastDrops: readonly string[] = ["e1", "e2"];
  failure: string | undefined;
  skipped: { effectId: string; reason: "too-small" | "original-unavailable" }[] = [];
  pruneContext = (request: PruneAsk, dryRun: boolean): Promise<PruneOutcome> => {
    this.calls.push({ request, dryRun });
    if (this.failure !== undefined) return Promise.reject(new Error(this.failure));
    if (request.mode === "restore") {
      const restored = request.effectIds ?? this.held;
      if (!dryRun) this.held = [];
      return Promise.resolve({ mode: "restore", restored });
    }
    const wanted = request.mode === "ids" ? request.effectIds : this.keepLastDrops;
    if (!dryRun) this.held = [...wanted];
    return Promise.resolve({
      mode: request.mode,
      dryRun,
      dropped: wanted.map((effectId, age) => ({
        effectId,
        operation: `op-${effectId}`,
        originalBytes: 3000,
        age: age + 2,
      })),
      skipped: this.skipped,
      bytesBefore: 9000,
      bytesAfter: 1000,
      tokensSaved: 2666,
      observed: true,
    });
  };
}

async function mount(
  blocks: FakeBlocks | undefined,
  settings = {},
  running = false,
  prune?: FakePrune,
) {
  const listeners = new Set<() => void>();
  const control = {
    ...(blocks === undefined ? {} : { contextBlocks: blocks }),
    ...(prune === undefined ? {} : { pruneContext: prune.pruneContext }),
    onContextChanged: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    instructionPreview: () =>
      Promise.resolve({
        status: "ready" as const,
        text: "x".repeat(400),
        settingsRevision: 1,
        skillCount: 0,
        sources: [],
        revisions: [],
      }),
  } as unknown as RuntimeControl;
  const m = await mountFeature(
    {
      id: "host",
      install: (context) =>
        contextViewerFeature({ client: context.client, control }).install(context),
    },
    ["palette"],
    { settings, columns: 100, rows: 50 },
  );
  unmounts.push(() => m.view.unmount());
  if (running) {
    m.emit(
      { type: "session.opened", sessionId: "s", seq: 1, title: "" },
      { type: "run.started", sessionId: "s", seq: 2, runId: "r1" },
    );
    m.client.switchSession("s");
  }
  await m.actions.run(CONTEXT_OPEN);
  await m.settle();
  await m.settle();
  const press = async (name: RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
    await m.settle();
  };
  return { ...m, press, changed: () => listeners.forEach((listener) => listener()) };
}

describe("context viewer", () => {
  it("lists the instructions and every block with its estimated size, and totals them", async () => {
    const t = await mount(new FakeBlocks());
    const frame = t.view.frame();
    expect(frame).toContain("System and instructions");
    expect(frame).toContain("134 tok");
    expect(frame).toContain("run_command");
    expect(frame).toContain("Attachments");
    expect(frame).toContain("Tool result");
    expect(frame).toContain("estimates");
    // 134 (instructions) + 10 + 30 + 5 + 100 + 10 = 289 over 6 blocks.
    expect(frame).toContain("6 blocks, about 289 tokens");
  });

  it("drops a turn only after the confirm, and the dropped blocks stay listed but stop counting", async () => {
    const blocks = new FakeBlocks();
    const t = await mount(blocks);
    await t.press(/^Drop$/u);
    expect(blocks.dropped).toEqual([]);
    expect(t.view.frame()).toContain("Drop this turn from future context?");
    await t.press(/^Keep$/u);
    expect(blocks.dropped).toEqual([]);
    await t.press(/^Drop$/u);
    await t.press(/^Drop$/u);
    expect(blocks.dropped).toEqual(["a"]);
    const frame = t.view.frame();
    expect(frame).toContain("Dropped. It will not be sent again");
    expect(frame).toContain("text 1");
    expect(frame).toContain("dropped");
    expect(frame).toContain("4 blocks, about 249 tokens");
  });

  it("offers no drop for an unfinished turn and refuses while a run is active", async () => {
    const t = await mount(new FakeBlocks());
    // Only the finished turn a carries a button (getByRole fails on none or on several).
    expect(t.view.getByRole("button", { name: /^Drop$/u })).toBeDefined();
    const busy = await mount(new FakeBlocks(), {}, true);
    await busy.press(/^Drop$/u);
    expect(busy.view.frame()).toContain("A run is active: stop it before dropping anything.");
    expect(busy.view.frame()).not.toContain("Drop this turn from future context?");
  });

  it("shows the runtime's refusal, and says when the runtime cannot show its context", async () => {
    const blocks = new FakeBlocks();
    blocks.result = { ok: false, reason: "the turn is still running" };
    const t = await mount(blocks, { contextView: { confirmDrop: false } });
    await t.press(/^Drop$/u);
    expect(t.view.frame()).toContain("Could not drop: the turn is still running");
    const none = await mount(undefined);
    expect(none.view.frame()).toContain("This runtime cannot show its context.");
  });

  describe("pruning old tool results", () => {
    it("previews without changing anything, then drops exactly the previewed results", async () => {
      const prune = new FakePrune();
      const t = await mount(new FakeBlocks(), {}, false, prune);
      expect(t.view.frame()).toContain("autoPruneKeepLast");
      await t.press(/^Preview keep last 20$/u);
      expect(prune.calls).toEqual([{ request: { mode: "keep-last", count: 20 }, dryRun: true }]);
      const preview = t.view.frame();
      expect(preview).toContain(
        "Would drop 2, skip 0. 9000 to 1000 bytes, about 2666 tokens saved.",
      );
      expect(preview).toContain("op-e1 e1, 3000 bytes, 2 turns back");
      expect(preview).toContain("op-e2 e2, ");
      expect(prune.held).toEqual([]);
      await t.press(/^Apply$/u);
      expect(prune.calls.at(-1)).toEqual({
        request: { mode: "ids", effectIds: ["e1", "e2"] },
        dryRun: false,
      });
      expect(prune.held).toEqual(["e1", "e2"]);
      expect(t.view.frame()).toContain("Dropped 2, skipped 0.");
      expect(t.view.queryByRole("button", { name: /^Apply$/u })).toBeNull();
    });

    it("previews and applies only the ticked results, uses the keep-last setting, and restores", async () => {
      const prune = new FakePrune();
      const t = await mount(new FakeBlocks(), { contextView: { pruneKeepLast: 3 } }, false, prune);
      await t.press(/^Preview keep last 3$/u);
      await t.view.user.press(t.view.getByRole("button", { name: /^Select op-e2$/u }));
      await t.press(/^Preview selected \(1\)$/u);
      expect(prune.calls.at(-1)).toEqual({
        request: { mode: "ids", effectIds: ["e2"] },
        dryRun: true,
      });
      await t.press(/^Apply$/u);
      expect(prune.held).toEqual(["e2"]);
      await t.press(/^Restore all$/u);
      expect(prune.calls.at(-1)).toEqual({ request: { mode: "restore" }, dryRun: false });
      expect(prune.held).toEqual([]);
      expect(t.view.frame()).toContain("Restored 1.");
    });

    it("applies what the preview listed even after the context changed in between", async () => {
      const prune = new FakePrune();
      const t = await mount(new FakeBlocks(), {}, false, prune);
      await t.press(/^Preview keep last 20$/u);
      // A run added results since: a recomputed keep-last would now leave out different ones.
      prune.keepLastDrops = ["e2", "e3"];
      t.changed();
      await t.settle();
      await t.press(/^Apply$/u);
      expect(prune.held).toEqual(["e1", "e2"]);
    });

    it("applies a preview of more than 128 results in requests of at most 128, as one report", async () => {
      const prune = new FakePrune();
      prune.keepLastDrops = Array.from({ length: 130 }, (_, index) => `e${index}`);
      const t = await mount(new FakeBlocks(), {}, false, prune);
      await t.press(/^Preview keep last 20$/u);
      await t.press(/^Apply$/u);
      const applied = prune.calls.filter((call) => !call.dryRun).map((call) => call.request);
      expect(applied).toEqual([
        { mode: "ids", effectIds: prune.keepLastDrops.slice(0, 128) },
        { mode: "ids", effectIds: prune.keepLastDrops.slice(128) },
      ]);
      expect(t.view.frame()).toContain("Dropped 130, skipped 0.");
    });

    it("explains skipped results and a refusal, and nothing is applied while a run is active", async () => {
      const prune = new FakePrune();
      prune.skipped = [
        { effectId: "e9", reason: "too-small" },
        { effectId: "e8", reason: "original-unavailable" },
      ];
      const t = await mount(new FakeBlocks(), {}, false, prune);
      await t.press(/^Preview keep last 20$/u);
      expect(t.view.frame()).toContain("Skipped e9: too small to save anything");
      expect(t.view.frame()).toContain("Skipped e8: its original is no longer stored");
      prune.failure = "session is not open";
      await t.press(/^Restore all$/u);
      expect(t.view.frame()).toContain("Could not prune: session is not open");
      const busy = await mount(new FakeBlocks(), {}, true, new FakePrune());
      await busy.press(/^Preview keep last 20$/u);
      expect(busy.view.frame()).toContain("A run is active");
    });

    it("re-reads the blocks when the runtime reports a context change, and hides without support", async () => {
      const blocks = new FakeBlocks();
      const t = await mount(blocks, {}, false, new FakePrune());
      expect(t.view.frame()).not.toContain("text 9");
      blocks.blocks = [...blocks.blocks, block("9", "z")];
      t.changed();
      await t.settle();
      expect(t.view.frame()).toContain("text 9");
      const plain = await mount(new FakeBlocks());
      expect(plain.view.frame()).toContain("System and instructions");
      expect(plain.view.frame()).not.toContain("Old tool results");
    });
  });
});
