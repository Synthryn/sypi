import { describe, expect, it } from "vitest";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { recordedControl } from "../../../../apps/sypi/src/runtime/recorded.ts";

const NOW = { runtimeId: "rt", historyId: "h", sessionId: "live" };

/** A session of three one-turn admissions, newest first, listed two to a page like the runtime pages. */
function peer(): RemoteProfilePeer {
  const turns: Record<string, readonly string[]> = {
    c: ["third question", "third answer"],
    b: ["second question", "second answer"],
    a: ["  first question\nover two lines", "first answer"],
  };
  const order = ["c", "b", "a"];
  return {
    pageRecordedAdmissions: (_identity: unknown, cursor?: string) => {
      const at = cursor === undefined ? 0 : Number(cursor);
      return Promise.resolve({
        admissions: order.slice(at, at + 2).map((submissionId) => ({ submissionId })),
        nextCursor: at + 2 < order.length ? String(at + 2) : null,
      });
    },
    pageRecordedMessages: (_identity: unknown, selection?: { submissionId: string }) => {
      const turn = turns[selection?.submissionId ?? "c"];
      if (turn === undefined) return Promise.resolve({ status: "unavailable", submissionId: null });
      return Promise.resolve({
        status: "available",
        submissionId: selection?.submissionId ?? "c",
        nextCursor: null,
        messages: turn.map((text, at) => ({
          kind: at === 0 ? "user-message" : "assistant-message",
          sequence: String(at + 1),
          text,
        })),
      });
    },
    getAdmissionMetadata: () => Promise.resolve({}),
    searchRecordedMessages: () => Promise.resolve({}),
    pageFilteredRecordedSessions: () => Promise.resolve({}),
  } as unknown as RemoteProfilePeer;
}

describe("recorded sessions made of several admissions", () => {
  const control = recordedControl(peer(), () => NOW);

  it("opens with the first message of the oldest admission, not the latest one", async () => {
    expect(await control?.opening("old")).toBe("  first question\nover two lines");
  });

  it("reads the last messages across admissions, oldest first", async () => {
    const recent = await control?.recent("old", 3);
    expect(recent?.map((message) => message.text)).toEqual([
      "second answer",
      "third question",
      "third answer",
    ]);
    const all = await control?.recent("old", 50);
    expect(all).toHaveLength(6);
    expect(all?.[0]?.text).toContain("first question");
  });

  it("has no opening or recent messages for a session with no admissions", async () => {
    const empty = {
      pageRecordedAdmissions: () => Promise.resolve({ admissions: [], nextCursor: null }),
      pageRecordedMessages: () => Promise.reject(new Error("unused")),
      getAdmissionMetadata: () => Promise.resolve({}),
      searchRecordedMessages: () => Promise.resolve({}),
      pageFilteredRecordedSessions: () => Promise.resolve({}),
    } as unknown as RemoteProfilePeer;
    const none = recordedControl(empty, () => NOW);
    expect(await none?.opening("x")).toBeUndefined();
    expect(await none?.recent("x", 5)).toEqual([]);
  });
});
