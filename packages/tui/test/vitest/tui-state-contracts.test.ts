import { describe, expect, it } from "vitest";
import { aggregateTuiActivity, type TuiActivityNode } from "../../src/activity-state.ts";
import { selectTuiBlocker, type TuiBlockerState } from "../../src/blocker-state.ts";
import {
  commitTuiTranscriptMessage,
  createTuiTranscriptState,
  reduceTuiTranscriptEvent,
  setTuiFooterProjection,
  tuiTranscriptText,
  type TuiTranscriptEvent,
  type TuiTranscriptState,
} from "../../src/transcript-state.ts";

function start(eventId: string, cursor: number, messageId: string): TuiTranscriptEvent {
  return { kind: "message-start", eventId, cursor, messageId, role: "assistant" };
}

function fragment(
  eventId: string,
  cursor: number,
  messageId: string,
  sequence: number,
  text: string,
): TuiTranscriptEvent {
  return {
    kind: "fragment",
    eventId,
    cursor,
    messageId,
    partId: "text",
    partOrder: 0,
    sequence,
    text,
  };
}

function reduce(state: TuiTranscriptState, event: TuiTranscriptEvent): TuiTranscriptState {
  return reduceTuiTranscriptEvent(state, event).state;
}

describe("TUI blocker state", () => {
  it("selects permission before question, recovery, and composer blockers", () => {
    const blockers: TuiBlockerState[] = [
      { kind: "composer", id: "composer", draft: "draft", placeholder: "prompt" },
      { kind: "location", id: "location", path: "/tmp/project", message: "project moved" },
      { kind: "question", id: "question", prompt: "which one?", fields: [] },
      { kind: "permission", id: "permission", tool: "write", message: "allow write?" },
    ];

    expect(selectTuiBlocker(blockers)).toEqual(blockers[3]);
  });

  it("uses blocker identity as a deterministic tie-breaker", () => {
    const selected = selectTuiBlocker([
      { kind: "question", id: "z-question", prompt: "z", fields: [] },
      { kind: "question", id: "a-question", prompt: "a", fields: [] },
    ]);
    expect(selected).toMatchObject({ kind: "question", id: "a-question" });
  });
});

describe("TUI root-child activity", () => {
  it("aggregates reachable child focus, unread state, and highest attention", () => {
    const aggregate = aggregateTuiActivity("root", [
      { id: "grandchild", parentId: "child", status: "failed", focused: false, unread: false },
      { id: "outside", status: "running", focused: true, unread: true },
      {
        id: "child",
        parentId: "root",
        status: "blocked",
        focused: true,
        unread: true,
        blocker: { kind: "permission", id: "permission", tool: "write", message: "allow write?" },
      },
      { id: "root", status: "running", focused: false, unread: false },
    ] satisfies readonly TuiActivityNode[]);

    expect(aggregate.nodeIds).toEqual(["child", "grandchild", "root"]);
    expect(aggregate.focused).toBe(true);
    expect(aggregate.focusedNodeId).toBe("child");
    expect(aggregate.focusedCount).toBe(1);
    expect(aggregate.busy).toBe(true);
    expect(aggregate.activeCount).toBe(2);
    expect(aggregate.unread).toBe(true);
    expect(aggregate.unreadCount).toBe(1);
    expect(aggregate.blocker).toMatchObject({ kind: "permission", id: "permission" });
    expect(aggregate.attention).toBe("blocked");
    expect(aggregate.attentionCount).toBe(3);
  });

  it("does not let cycles or duplicate ids expand the aggregate", () => {
    const aggregate = aggregateTuiActivity("root", [
      { id: "root", status: "idle", focused: false, unread: false },
      { id: "child", parentId: "root", status: "idle", focused: false, unread: false },
      { id: "cycle", parentId: "cycle", status: "running", focused: false, unread: false },
      { id: "child", parentId: "other", status: "failed", focused: false, unread: true },
    ] satisfies readonly TuiActivityNode[]);

    expect(aggregate.nodeIds).toEqual(["child", "root"]);
    expect(aggregate.attention).toBe("none");
  });
});

describe("TUI transcript replay contract", () => {
  it("buffers an end and fragments that arrive before message-start", () => {
    let state = createTuiTranscriptState();
    const earlyFragment = fragment("fragment-before-start", 2, "message-1", 0, "replayed");
    const earlyEnd: TuiTranscriptEvent = {
      kind: "message-end",
      eventId: "end-before-start",
      cursor: 3,
      messageId: "message-1",
      status: "complete",
    };

    const fragmentResult = reduceTuiTranscriptEvent(state, earlyFragment);
    expect(fragmentResult.kind).toBe("buffered");
    state = fragmentResult.state;
    const endResult = reduceTuiTranscriptEvent(state, earlyEnd);
    expect(endResult.kind).toBe("buffered");
    state = endResult.state;

    state = reduce(state, start("start", 1, "message-1"));
    expect(state.footer.text).toBe("replayed");
    expect(state.footer.status).toBe("complete");
    expect(state.drafts).toHaveLength(1);

    state = reduce(state, { kind: "replay-barrier", eventId: "barrier", cursor: 3 });
    expect(state.transcript[0]?.text).toBe("replayed");
    expect(state.orphanFragments).toHaveLength(0);
    expect(state.orphanEnds).toHaveLength(0);
  });

  it("keeps streamed fragments in the mutable footer until a replay barrier", () => {
    let state = createTuiTranscriptState();
    state = reduce(state, start("start", 0, "message-1"));
    const transcript = state.transcript;

    const second = reduceTuiTranscriptEvent(
      state,
      fragment("fragment-2", 2, "message-1", 2, "world"),
    );
    expect(second.kind).toBe("appended");
    expect(second.outOfOrder).toBe(false);
    state = second.state;

    const first = reduceTuiTranscriptEvent(
      state,
      fragment("fragment-0", 1, "message-1", 0, "hello "),
    );
    expect(first.kind).toBe("appended");
    expect(first.outOfOrder).toBe(true);
    state = first.state;
    expect(state.footer.text).toBe("hello world");
    expect(state.transcript).toBe(transcript);
    expect(state.cursor).toBe(2);

    state = reduce(state, {
      kind: "message-end",
      eventId: "end",
      cursor: 3,
      messageId: "message-1",
      status: "complete",
    });
    expect(state.footer.mode).toBe("settled");
    expect(state.transcript).toBe(transcript);

    state = reduce(state, { kind: "replay-barrier", eventId: "barrier", cursor: 3 });
    expect(state.transcript).toHaveLength(1);
    expect(state.transcript[0]?.text).toBe("hello world");
    expect(state.drafts).toHaveLength(0);
    expect(state.footer.mode).toBe("idle");
  });

  it("covers replays, reports conflicts, and never rewrites a committed row", () => {
    let state = createTuiTranscriptState();
    state = reduce(state, start("start", 0, "message-1"));
    state = reduce(state, fragment("fragment", 1, "message-1", 0, "stable"));
    const replay = reduceTuiTranscriptEvent(
      state,
      fragment("fragment", 1, "message-1", 0, "stable"),
    );
    expect(replay.kind).toBe("covered");
    expect(replay.state).toBe(state);

    const conflict = reduceTuiTranscriptEvent(
      state,
      fragment("conflict", 2, "message-1", 0, "changed"),
    );
    expect(conflict.kind).toBe("conflict");
    expect(conflict.state.footer.text).toBe("stable");

    state = reduce(state, {
      kind: "message-end",
      eventId: "end",
      cursor: 3,
      messageId: "message-1",
      status: "complete",
    });
    state = reduce(state, { kind: "replay-barrier", eventId: "barrier", cursor: 3 });
    const transcript = state.transcript;

    const coveredAfterCommit = reduceTuiTranscriptEvent(
      state,
      fragment("replayed-after-commit", 1, "message-1", 0, "stable"),
    );
    expect(coveredAfterCommit.kind).toBe("covered");
    expect(coveredAfterCommit.state.transcript).toBe(transcript);

    const ignoredAfterCommit = reduceTuiTranscriptEvent(
      state,
      fragment("late-after-commit", 4, "message-1", 1, " late"),
    );
    expect(ignoredAfterCommit.kind).toBe("ignored");
    expect(ignoredAfterCommit.state.transcript).toBe(transcript);
    expect(ignoredAfterCommit.state.transcript[0]?.text).toBe("stable");
  });

  it("allows a live message after the barrier and keeps footer-only changes cheap", () => {
    let state = createTuiTranscriptState();
    state = reduce(state, { kind: "replay-barrier", eventId: "barrier", cursor: 0 });
    state = reduce(state, start("start", 1, "live"));
    state = reduce(state, fragment("fragment", 2, "live", 0, "live text"));
    state = reduce(state, {
      kind: "message-end",
      eventId: "end",
      cursor: 3,
      messageId: "live",
      status: "complete",
    });
    expect(state.transcript[0]?.text).toBe("live text");

    const transcript = state.transcript;
    const next = setTuiFooterProjection(state, {
      mode: "input",
      messageId: undefined,
      text: "draft prompt",
      status: undefined,
      cursor: 4,
    });
    expect(next.transcript).toBe(transcript);
    expect(next.footer.text).toBe("draft prompt");

    const explicit = commitTuiTranscriptMessage(next, "missing");
    expect(explicit).toBe(next);
    expect(tuiTranscriptText(next.fragments, "live")).toBe("live text");
  });
});
