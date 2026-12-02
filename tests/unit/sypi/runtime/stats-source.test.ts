import { describe, expect, it } from "vitest";
import { statsSource, type StatsSession } from "../../../../apps/sypi/src/runtime/stats-source.ts";

const identity = { runtimeId: "r", historyId: "h", sessionId: "s1" };
const owner: StatsSession = { id: "s1", identity, sequence: "9" };

function peer(over: Record<string, unknown> = {}) {
  return {
    pageSessionCatalog: () =>
      Promise.resolve({
        sessions: [{ identity, admissionSequence: "9" }],
        nextCursor: "more",
      }),
    pageSavedSessionRequests: () =>
      Promise.resolve({
        identity,
        profileId: "s1",
        requests: [
          { submissionId: "a", admissionSequence: "2", recovery: "completed" },
          { submissionId: "b", admissionSequence: "10", recovery: "pending" },
        ],
        nextCursor: null,
      }),
    getSessionUsage: (profileId: string, submissionId: string) =>
      Promise.resolve({ profileId, submissionId, status: "available", calls: [] }),
    ...over,
  } as never;
}

describe("stats source", () => {
  it("is absent when the peer cannot page the catalogue or saved requests", () => {
    expect(statsSource(peer({ pageSessionCatalog: undefined }), () => undefined)).toBeUndefined();
    expect(
      statsSource(peer({ pageSavedSessionRequests: undefined }), () => undefined),
    ).toBeUndefined();
  });

  it("lists every session, whatever its state, with the cursor to continue", async () => {
    const source = statsSource(peer(), () => undefined);
    expect(await source?.sessions()).toEqual({ sessions: [owner], cursor: "more" });
  });

  it("serves requests newest first by numeric sequence", async () => {
    const page = await statsSource(peer(), () => undefined)?.requests(owner);
    expect(page?.requests.map((request) => request.submissionId)).toEqual(["b", "a"]);
    expect(page?.cursor).toBeUndefined();
  });

  it("refuses requests and receipts that answer for another session", async () => {
    const other = { ...identity, sessionId: "s2" };
    const wrongPage = statsSource(
      peer({
        pageSavedSessionRequests: () =>
          Promise.resolve({ identity: other, profileId: "s2", requests: [], nextCursor: null }),
      }),
      () => undefined,
    );
    await expect(wrongPage?.requests(owner)).rejects.toThrow("another session");
    const wrongReceipt = statsSource(
      peer({
        getSessionUsage: () =>
          Promise.resolve({ profileId: "s2", submissionId: "a", status: "available", calls: [] }),
      }),
      () => undefined,
    );
    await expect(wrongReceipt?.receipt(owner, "a")).rejects.toThrow("mismatch");
  });
});
