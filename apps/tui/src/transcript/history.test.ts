import { expect, it } from "vitest";
import { createHistoryWindow } from "./history.ts";
import { createTranscriptState } from "./state.ts";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import type { SessionHistoryPage } from "../../../../packages/runtime/src/sessions/history-page.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
function page(index: number): SessionHistoryPage {
  return {
    identity,
    profileId: "profile",
    cursor: `page-${index}`,
    nextCursor: index === 8 ? null : `page-${index + 1}`,
    entries: Array.from({ length: 8 }, (_, part) => ({
      id: `saved-${index}-${part}`,
      messageId: `message-${index}-${part}`,
      kind: "assistant",
      content: `older ${index}/${part}`,
    })),
  };
}
function snapshot(): RuntimeClientSnapshot {
  return {
    connection: "connected",
    profile: { id: "profile", label: "Work" },
    projection: {
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      recent: [],
      submissions: [],
      completedStreams: [],
      waitingApprovals: [],
      runtime: "quiescent",
    },
    transcript: [{ id: "live", kind: "assistant", status: "running", content: "live text" }],
  };
}

it("evicts distant text pages and refetches their exact cursors in either direction", () => {
  const window = createHistoryWindow();
  expect(window.request("older")).toEqual({ index: 0 });
  for (let index = 0; index < 6; index++) {
    window.accept(index, page(index));
    expect(window.read().entries.length).toBeLessThanOrEqual(24);
    expect(window.read().retainedPages).toBeLessThanOrEqual(3);
  }
  expect(window.read().includesTail).toBe(false);
  expect(window.read().entries[0]?.id).toBe("saved-5-0");
  expect(window.request("newer")).toEqual({ cursor: "page-2", index: 2 });
  window.accept(2, page(2));
  expect(window.request("older")).toEqual({ cursor: "page-5", index: 5 });
  expect(window.read().entries.at(-1)?.id).toBe("saved-2-7");
  window.accept(5, page(5));
  expect(window.read().entries[0]?.id).toBe("saved-5-0");
});

it("prepends older pages without moving the selected entry during streaming", async () => {
  const initial = snapshot();
  const state = createTranscriptState(initial, () => {});
  const reads: (string | undefined)[] = [];
  state.setHistoryLoader(async (_identity, _profile, cursor) => {
    reads.push(cursor);
    return page(cursor === undefined ? 0 : Number(cursor.slice(5)));
  });
  expect(state.read(80, 24).entries[0]?.id).toBe("live");
  await Promise.resolve(state.actions["transcript.older.0"]?.());
  expect(state.read(80, 24).entries.map((entry) => entry.id)).toContain("live");
  // Earlier walks back until reaching the saved boundary, which requests another page.
  for (let index = 0; index < 7; index++) void state.actions["transcript.earlier.0"]?.();
  const anchored = state.read(80, 24).entries[0]?.id;
  await Promise.resolve(state.actions["transcript.older.0"]?.());
  expect(state.read(80, 24).entries[0]?.id).toBe(anchored);
  state.updateSnapshot({
    ...initial,
    transcript: [
      ...initial.transcript,
      { id: "new-live", kind: "assistant", status: "running", content: "new streamed text" },
    ],
  });
  expect(state.read(80, 24).entries[0]?.id).toBe(anchored);
  expect(reads).toContain("page-1");
  void state.actions["transcript.live.0"]?.();
  expect(state.read(80, 24).following).toBe(true);
  expect(state.read(80, 24).total).toBe(2);
});

it("refuses late history after profile switches, disconnects, Live and disposal", async () => {
  for (const change of ["profile", "disconnect", "live", "dispose"] as const) {
    const initial = snapshot();
    const state = createTranscriptState(initial, () => {});
    let finish: ((value: SessionHistoryPage) => void) | undefined;
    state.setHistoryLoader(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = state.actions["transcript.older.0"]?.();
    if (change === "profile")
      state.updateSnapshot({ ...initial, profile: { id: "other", label: "Other" } });
    else if (change === "disconnect")
      state.updateSnapshot({ ...initial, connection: "disconnected" });
    else if (change === "live") void state.actions["transcript.live.0"]?.();
    else state.dispose();
    finish?.(page(0));
    await Promise.resolve(pending);
    expect(state.read(80, 24).total).toBe(1);
  }
});

it("reports unavailable history and keeps captured content usable", async () => {
  const state = createTranscriptState(snapshot(), () => {});
  state.setHistoryLoader(async () => {
    throw new Error("not retained");
  });
  await Promise.resolve(state.actions["transcript.older.0"]?.());
  expect(state.read(80, 24).message).toContain("Older history unavailable");
  expect(state.read(80, 24).entries[0]?.content).toBe("live text");
});

it("pages past a status-only first entry using the oldest canonical captured message", async () => {
  for (const canonical of [false, true]) {
    const initial = snapshot();
    const state = createTranscriptState(
      {
        ...initial,
        transcript: [
          {
            id: "assistant-stopped",
            kind: "assistant",
            status: "cancelled",
            content: "Stopped before any reply",
          },
          ...(canonical
            ? [
                {
                  id: "user-saved",
                  kind: "user" as const,
                  status: "completed" as const,
                  content: "saved question",
                  canonicalMessage: true as const,
                },
              ]
            : []),
        ],
      },
      () => {},
    );
    state.setHistoryLoader(async (_identity, _profile, _cursor, _limit, beforeMessageId) => {
      expect(beforeMessageId).toBe(canonical ? "user-saved" : undefined);
      if (beforeMessageId === "assistant-stopped") throw new Error("history anchor unavailable");
      return page(0);
    });
    await Promise.resolve(state.actions["transcript.older.0"]?.());
    expect(state.read(80, 24).total).toBe(canonical ? 10 : 9);
    expect(state.read(80, 24).message).not.toContain("Older history unavailable");
  }
});
