import { describe, expect, it } from "vitest";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import { historyControl } from "../../../../apps/sypi/src/runtime/history.ts";

const IDENTITY = { runtimeId: "rt", historyId: "h", sessionId: "live" };

const snapshot = (
  over: Partial<RuntimeClientSnapshot> = {},
  transcript: RuntimeClientSnapshot["transcript"] = [],
): RuntimeClientSnapshot =>
  ({
    connection: "connected",
    profile: { id: "work", label: "Work" },
    projection: { identity: IDENTITY },
    transcript,
    ...over,
  }) as unknown as RuntimeClientSnapshot;

function peerOf() {
  const calls: unknown[][] = [];
  const peer = {
    pageSessionHistory: (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({
        cursor: "c0",
        nextCursor: "c1",
        entries: [{ id: "h-1", messageId: "user-1", kind: "user", content: "hello" }],
      });
    },
  } as unknown as RemoteProfilePeer;
  return { peer, calls };
}

describe("history control", () => {
  it("lists a part's tool calls after it, and leaves out an empty text that only made calls", async () => {
    const tool = { id: "tool-r-1", status: "completed", title: "call-1", content: "out" };
    const peer = {
      pageSessionHistory: () =>
        Promise.resolve({
          cursor: "c0",
          nextCursor: null,
          entries: [
            {
              id: "h-1",
              messageId: "a-1",
              kind: "assistant",
              content: "looking",
              tools: [{ ...tool, tool: "read", input: '{"path":"a"}' }],
            },
            {
              id: "h-2",
              messageId: "a-2",
              kind: "assistant",
              content: "",
              tools: [{ ...tool, id: "tool-r-2", status: "unknown", refused: true }],
            },
          ],
        }),
    } as unknown as RemoteProfilePeer;
    const page = await historyControl(peer, () => snapshot())?.page(undefined, 5);
    expect(page?.entries).toEqual([
      { id: "h-1", role: "assistant", text: "looking" },
      {
        id: "tool-r-1",
        role: "assistant",
        text: "",
        call: { name: "read", input: '{"path":"a"}', output: "out", status: "done" },
      },
      {
        id: "tool-r-2",
        role: "assistant",
        text: "",
        call: { name: "tool", input: "", output: "out", status: "unknown", refused: true },
      },
    ]);
  });

  it("anchors the first page on the oldest canonical message the snapshot shows", async () => {
    const { peer, calls } = peerOf();
    const control = historyControl(peer, () =>
      snapshot({}, [
        { id: "assistant-stopped", kind: "assistant", status: "cancelled", content: "x" },
        {
          id: "user-saved",
          kind: "user",
          status: "completed",
          content: "q",
          canonicalMessage: true,
        },
        {
          id: "assistant-saved",
          kind: "assistant",
          status: "completed",
          content: "a",
          canonicalMessage: true,
        },
      ]),
    );
    const page = await control?.page(undefined, 5);
    expect(calls[0]).toEqual([IDENTITY, "work", undefined, 5, "user-saved"]);
    expect(page).toEqual({
      cursor: "c0",
      next: "c1",
      entries: [{ id: "h-1", role: "user", text: "hello" }],
    });
    await control?.page("c1", 5);
    expect(calls[1]).toEqual([IDENTITY, "work", "c1", 5, undefined]);
  });

  it("pages the whole saved history from the newest message when asked, whatever the snapshot shows", async () => {
    const { peer, calls } = peerOf();
    const control = historyControl(peer, () =>
      snapshot({}, [
        {
          id: "user-saved",
          kind: "user",
          status: "completed",
          content: "q",
          canonicalMessage: true,
        },
      ]),
    );
    await control?.page(undefined, 5, "newest");
    expect(calls[0]).toEqual([IDENTITY, "work", undefined, 5, undefined]);
  });

  it("names its owner by session and profile, and has none while disconnected", () => {
    const { peer } = peerOf();
    let now = snapshot();
    const control = historyControl(peer, () => now);
    const first = control?.owner();
    expect(first).toBeDefined();
    now = snapshot({ profile: { id: "play", label: "Play" } });
    expect(control?.owner()).not.toBe(first);
    now = snapshot({ connection: "disconnected" });
    expect(control?.owner()).toBeUndefined();
  });

  it("is absent when the peer cannot page history", () => {
    expect(historyControl({} as RemoteProfilePeer, () => snapshot())).toBeUndefined();
  });
});
