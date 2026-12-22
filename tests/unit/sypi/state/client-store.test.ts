import { describe, expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../apps/sypi/src/state/events.ts";
import {
  selectDraft,
  selectMessage,
  selectPendingApprovals,
  shallowEqualArray,
} from "../../../../apps/sypi/src/state/selectors.ts";

/** A store whose frame fires only when the test says so. */
function manual() {
  let pending: (() => void) | undefined;
  const store = createClientStore({
    schedule: (flush) => {
      pending = flush;
      return () => {
        pending = undefined;
      };
    },
  });
  return { store, frame: () => pending?.() };
}

function stream(): UiEvent[] {
  let seq = 0;
  const s = "s1";
  return [
    { type: "session.opened", sessionId: s, seq: ++seq, title: "Work" },
    { type: "message.started", sessionId: s, seq: ++seq, messageId: "m1", role: "user" },
    { type: "block.delta", sessionId: s, seq: ++seq, messageId: "m1", blockId: "b1", text: "hi" },
    { type: "message.started", sessionId: s, seq: ++seq, messageId: "m2", role: "assistant" },
    { type: "run.started", sessionId: s, seq: ++seq, runId: "r1" },
    { type: "block.delta", sessionId: s, seq: ++seq, messageId: "m2", blockId: "b2", text: "ok" },
    {
      type: "toolcall.started",
      sessionId: s,
      seq: ++seq,
      messageId: "m2",
      toolCallId: "t1",
      name: "read",
      input: "{}",
    },
    {
      type: "approval.requested",
      sessionId: s,
      seq: ++seq,
      approvalId: "a1",
      toolCallId: "t1",
      prompt: "run?",
    },
  ];
}

describe("event projection", () => {
  it("applies 1,000 deltas of one frame as one store update", () => {
    const { store, frame } = manual();
    let updates = 0;
    store.subscribe(() => void (updates += 1));
    const events: UiEvent[] = [
      { type: "message.started", sessionId: "s", seq: 1, messageId: "m", role: "assistant" },
    ];
    for (let i = 0; i < 1000; i++) {
      events.push({
        type: "block.delta",
        sessionId: "s",
        seq: i + 2,
        messageId: "m",
        blockId: "b",
        text: "x",
      });
    }
    for (const event of events) store.push(event);
    expect(updates).toBe(0);
    frame();
    expect(updates).toBe(1);
    expect(store.get().entities.blocks["b"]?.text).toHaveLength(1000);
  });

  it("keeps IDs stable and content single across a replayed stream", () => {
    const { store } = manual();
    store.push(...stream());
    store.flush();
    const before = store.get();
    store.push(...stream());
    store.flush();
    expect(store.get()).toBe(before);
    expect(store.get().entities.blocks["b1"]?.text).toBe("hi");
    expect(store.get().entities.sessions["s1"]?.messageIds).toEqual(["m1", "m2"]);
    const fresh = manual().store;
    fresh.push(...stream());
    fresh.flush();
    expect(fresh.get().entities).toEqual(before.entities);
  });

  it("drops a partially replayed suffix but applies the new tail", () => {
    const { store } = manual();
    const events = stream();
    store.push(...events);
    store.flush();
    store.push(...events.slice(5), {
      type: "block.delta",
      sessionId: "s1",
      seq: 9,
      messageId: "m2",
      blockId: "b2",
      text: "!",
    });
    store.flush();
    expect(store.get().entities.blocks["b2"]?.text).toBe("ok!");
  });

  it("shares untouched messages across updates", () => {
    const { store } = manual();
    store.push(...stream());
    store.flush();
    const first = selectMessage(store.get(), "m1");
    const firstBlock = store.get().entities.blocks["b1"];
    const second = selectMessage(store.get(), "m2");
    store.push({
      type: "block.delta",
      sessionId: "s1",
      seq: 9,
      messageId: "m2",
      blockId: "b2",
      text: "more",
    });
    store.flush();
    expect(selectMessage(store.get(), "m1")).toBe(first);
    expect(selectMessage(store.get(), "m2")).toBe(second);
    expect(store.get().entities.blocks["b1"]).toBe(firstBlock);
  });

  it("tracks approvals and tool calls through their lifecycle", () => {
    const { store } = manual();
    store.push(...stream());
    store.flush();
    expect(selectPendingApprovals(store.get(), "s1")).toHaveLength(1);
    store.push(
      { type: "toolcall.output", sessionId: "s1", seq: 9, toolCallId: "t1", text: "out" },
      { type: "toolcall.finished", sessionId: "s1", seq: 10, toolCallId: "t1", ok: true },
      { type: "approval.resolved", sessionId: "s1", seq: 11, approvalId: "a1", approved: true },
      { type: "run.finished", sessionId: "s1", seq: 12, runId: "r1", status: "done" },
    );
    store.flush();
    const { entities } = store.get();
    expect(entities.toolCalls["t1"]).toMatchObject({ output: "out", status: "done" });
    expect(entities.runs["r1"]?.status).toBe("done");
    const a = selectPendingApprovals(store.get(), "s1");
    expect(a).toHaveLength(0);
    expect(shallowEqualArray(a, selectPendingApprovals(store.get(), "s1"))).toBe(true);
  });
});

describe("client-only UI state", () => {
  it("keeps each session's draft, anchor, expanded cards and drawers across switching", () => {
    const { store } = manual();
    store.switchSession("a");
    store.setDraft("a", "half a thought");
    store.setScrollAnchor("a", { messageId: "m1", offset: 3 });
    store.toggleExpanded("a", "t1");
    store.setDrawer("a", "left", true);
    store.switchSession("b");
    store.setDraft("b", "other");
    store.switchSession("a");
    const ui = store.get().ui["a"];
    expect(selectDraft(store.get(), "a")).toBe("half a thought");
    expect(selectDraft(store.get(), "b")).toBe("other");
    expect(ui?.scrollAnchor).toEqual({ messageId: "m1", offset: 3 });
    expect(ui?.expanded).toEqual({ t1: true });
    expect(ui?.drawers).toEqual({ left: true });
    store.toggleExpanded("a", "t1");
    store.setDrawer("a", "left", false);
    expect(store.get().ui["a"]?.expanded).toEqual({});
    expect(store.get().ui["a"]?.drawers).toEqual({});
  });

  it("does not notify when a UI value is unchanged", () => {
    const { store } = manual();
    store.setDraft("a", "x");
    const before = store.get();
    store.setDraft("a", "x");
    expect(store.get()).toBe(before);
  });
});
