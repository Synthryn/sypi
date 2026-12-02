import { describe, expect, it } from "vitest";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { recordedControl } from "../../../../apps/sypi/src/runtime/recorded.ts";

const LIVE = { runtimeId: "rt", historyId: "h", sessionId: "live" };

function peerOf() {
  const log: string[] = [];
  const filterPages: Record<string, { sessions: unknown[]; nextCursor: string | null }> = {
    first: { sessions: [{ identity: { ...LIVE, sessionId: "a" } }], nextCursor: "second" },
    second: { sessions: [{ identity: { ...LIVE, sessionId: "b" } }], nextCursor: null },
  };
  const peer = {
    pageRecordedAdmissions: (identity: { sessionId: string }, cursor?: string) => {
      log.push(`admissions ${identity.sessionId} ${cursor ?? "-"}`);
      return Promise.resolve({
        admissions: [
          {
            submissionId: "s1",
            profileId: "work",
            admissionSequence: "7",
            completion: "completed",
          },
          {
            submissionId: "s2",
            profileId: "work",
            admissionSequence: "6",
            completion: "incomplete",
          },
        ],
        nextCursor: "more",
      });
    },
    getAdmissionMetadata: (submissionId: string) =>
      Promise.resolve(
        submissionId === "gone"
          ? { status: "unavailable" }
          : { status: "available", submissionId, completion: "completed", sequence: 7 },
      ),
    searchRecordedMessages: () =>
      Promise.resolve({
        hits: [
          {
            identity: { ...LIVE, sessionId: "old" },
            submissionId: "s1",
            messageSequence: "2",
            kind: "user-message",
            excerpt: "needle",
          },
        ],
        nextCursor: null,
      }),
    pageFilteredRecordedSessions: (_filter: unknown, cursor?: string) =>
      Promise.resolve(filterPages[cursor ?? "first"]),
    pageRecordedMessages: (
      _identity: unknown,
      selection?: { submissionId: string; cursor?: string },
    ) => {
      log.push(`messages ${selection?.submissionId ?? "-"}`);
      return Promise.resolve({
        status: "available",
        submissionId: "s1",
        messages: [{ sequence: "1", kind: "assistant-message", text: "answer" }],
        nextCursor: null,
      });
    },
  } as unknown as RemoteProfilePeer;
  return { peer, log };
}

describe("recorded control", () => {
  it("reads admissions of another session under the open session's history", async () => {
    const { peer, log } = peerOf();
    const control = recordedControl(peer, () => LIVE);
    const page = await control?.admissions("old", "c1");
    expect(log).toEqual(["admissions old c1"]);
    expect(page).toEqual({
      items: [
        { submissionId: "s1", profileId: "work", sequence: "7", completed: true },
        { submissionId: "s2", profileId: "work", sequence: "6", completed: false },
      ],
      next: "more",
    });
  });

  it("turns admission metadata into lines, and nothing into undefined", async () => {
    const control = recordedControl(peerOf().peer, () => LIVE);
    expect(await control?.preview("s1")).toEqual([
      "submissionId: s1",
      "completion: completed",
      "sequence: 7",
    ]);
    expect(await control?.preview("gone")).toBeUndefined();
  });

  it("maps search hits and joins every page of a filter", async () => {
    const control = recordedControl(peerOf().peer, () => LIVE);
    expect(await control?.search("needle")).toEqual({
      items: [
        { sessionId: "old", submissionId: "s1", sequence: "2", kind: "user", excerpt: "needle" },
      ],
      next: undefined,
    });
    expect([...((await control?.matching({ profileId: "work", state: null })) ?? [])]).toEqual([
      "a",
      "b",
    ]);
  });

  it("reads one named admission's messages", async () => {
    const { peer, log } = peerOf();
    const control = recordedControl(peer, () => LIVE);
    expect(await control?.messages("old", "s1")).toEqual({
      ok: true,
      messages: [{ sequence: "1", role: "assistant", text: "answer" }],
    });
    expect(log).toEqual(["messages s1"]);
  });

  it("refuses while no session is open and is absent on a peer that cannot read recordings", async () => {
    const control = recordedControl(peerOf().peer, () => undefined);
    expect(await control?.messages("old")).toEqual({ ok: false, reason: "no session is open" });
    await expect(control?.admissions("old")).rejects.toThrow("no session is open");
    expect(recordedControl({} as RemoteProfilePeer, () => LIVE)).toBeUndefined();
  });
});
