import { expect, it, vi } from "vitest";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";
import { INITIAL_REQUEST_ID } from "../../../../packages/runtime/src/agent/file-turn.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import * as receiptStores from "../../../../packages/runtime/src/storage/usage-receipts.ts";

async function fixture() {
  let receiptReads = 0;
  const openStore = receiptStores.openUsageReceiptStore;
  const spy = vi.spyOn(receiptStores, "openUsageReceiptStore").mockImplementation((options) => {
    const store = openStore(options);
    return {
      ...store,
      read(observation) {
        receiptReads++;
        return store.read(observation);
      },
      readReviewer(scope, effect) {
        receiptReads++;
        return store.readReviewer?.(scope, effect) ?? { status: "unknown" };
      },
    };
  });
  const service = await recordedServiceFixture(
    "saved-request-pages",
    "client.session.usage.requests.page",
  );
  const { journal, stateDirectory, workspaceDirectory } = service;
  const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
  const identity = { ...service.identity, sessionId: "saved" };
  return {
    ...service,
    identity,
    views,
    receiptReads: () => receiptReads,
    async save(submissionId: string, clientId = "private-user", sessionId = "saved") {
      const scope = { identity: { ...identity, sessionId }, clientId, submissionId };
      await journal.admit({ scope, payload: { text: "private request" } });
      return scope;
    },
    async close() {
      try {
        await service.close();
      } finally {
        spy.mockRestore();
      }
    },
  };
}

it("saved request pages remain user-only and bind captured profile identity", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 66; index++) await f.save(`saved-${index}`);
    await f.save("foreign-client", "foreign");
    await f.save("foreign-profile", "private-user", "other");
    const first = await f.peer.pageSavedSessionRequests?.(f.identity);
    if (!first?.nextCursor) throw new Error("expected continuation");
    expect(first.requests).toHaveLength(64);
    // Another client instance of the same owner shares the catalog; another session does not.
    expect(first.requests.slice(0, 2).map((row) => row.submissionId)).toEqual([
      "foreign-client",
      "saved-65",
    ]);
    const changed = await f.peer.createProfile("Changed current profile");
    if (changed.status !== "created") throw new Error("profile unavailable");
    await f.peer.selectProfile(changed.profile.id);
    await f.save("after-cut");
    const next = await f.peer.pageSavedSessionRequests?.(f.identity, first.nextCursor);
    expect(next).toMatchObject({
      identity: f.identity,
      profileId: "saved",
      cursor: first.nextCursor,
      nextCursor: null,
    });
    expect(next?.requests.map((row) => row.submissionId)).toEqual([
      "saved-2",
      "saved-1",
      "saved-0",
    ]);
    expect(await f.peer.pageSavedSessionRequests?.(f.identity, first.cursor)).toEqual(first);
    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), { profileId: "saved" });
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      {},
      { profileId: "saved", clientId: "foreign" },
      { profileId: "saved", runtimeId: "foreign" },
      { profileId: "saved", historyId: "foreign" },
      { profileId: "saved", cursor: "" },
      { profileId: "saved", cursor: "\n" },
      { profileId: "saved", cursor: "x".repeat(16385) },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(invalid.kind === "response" && "error" in invalid && invalid.error.code).toBe(-32602);
    }
    await expect(
      f.peer.pageSavedSessionRequests?.({ ...f.identity, sessionId: "other" }, first.nextCursor),
    ).rejects.toThrow("saved request pages unavailable");
    expect(f.receiptReads()).toBe(0);
  } finally {
    await f.close();
  }
});

it("saved request pages preserve unknown usage and current metadata without reading receipts", async () => {
  const f = await fixture();
  try {
    const failed = await f.save("failed");
    const journalOnly = await f.save("journal-only");
    await f.journal.recordIntent(journalOnly, INITIAL_REQUEST_ID, { kind: "offline-control" });
    await f.journal.recordResult(journalOnly, INITIAL_REQUEST_ID, "cancelled");
    const first = await f.peer.pageSavedSessionRequests?.(f.identity);
    expect(first?.requests.map((row) => [row.submissionId, row.viewStatus])).toEqual([
      ["journal-only", null],
      ["failed", null],
    ]);
    const submission = await f.journal.readSubmission(failed);
    if (!submission) throw new Error("missing submission");
    expect(
      f.views.saveSessionView({
        ...failed,
        profileId: "saved",
        sequence: submission.admissionSequence,
        status: "provider-failed",
        journal: submission,
      }),
    ).toBe("saved");
    const before = await f.journal.lastSequence();
    const reread = await f.peer.pageSavedSessionRequests?.(f.identity, first?.cursor);
    expect(reread?.requests).toContainEqual(
      expect.objectContaining({ submissionId: "failed", viewStatus: "provider-failed" }),
    );
    expect(reread?.metadataTiming).toBe("current-records");
    expect(f.receiptReads()).toBe(0);
    expect(await f.journal.lastSequence()).toBe(before);
    const legacy = await f.peer.getSavedSessionRequests?.("saved");
    expect(legacy?.requests.map((row) => row.submissionId)).toEqual(["failed", "journal-only"]);
    expect(legacy?.truncated).toBe(false);
    const usage = await f.peer.getSessionUsage("saved", "journal-only");
    expect(usage).toMatchObject({
      profileId: "saved",
      submissionId: "journal-only",
      status: "unknown",
    });
    expect(f.receiptReads()).toBeGreaterThan(0);
    expect(JSON.stringify(usage)).not.toContain("private request");
  } finally {
    await f.close();
  }
});
