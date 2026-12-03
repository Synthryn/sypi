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

async function mount(blocks: FakeBlocks | undefined, settings = {}, running = false) {
  const control = {
    ...(blocks === undefined ? {} : { contextBlocks: blocks }),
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
  return { ...m, press };
}

describe("context viewer", () => {
  it("lists the instructions and every block with its estimated size, and totals them", async () => {
    const t = await mount(new FakeBlocks());
    const frame = t.view.frame();
    expect(frame).toContain("System and instructions");
    expect(frame).toContain("100 tok");
    expect(frame).toContain("run_command");
    expect(frame).toContain("Attachments");
    expect(frame).toContain("Tool result");
    expect(frame).toContain("estimates");
    // 100 (instructions) + 10 + 30 + 5 + 100 + 10 = 255 over 6 blocks.
    expect(frame).toContain("6 blocks, about 255 tokens");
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
    expect(frame).toContain("4 blocks, about 215 tokens");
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
});
