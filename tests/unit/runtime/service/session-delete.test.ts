import { expect, it } from "vitest";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";

// Starts a real private runtime, like the other recorded-session service tests.
it("deletes a saved session over the wire but refuses the open one", async () => {
  const f = await recordedServiceFixture("session-delete", "client.session.delete");
  try {
    if (!f.peer.deleteSession || !f.peer.pageSessionCatalog || !f.peer.getContextBlocks)
      throw new Error("session deletion peer unavailable");
    const saved = {
      identity: { ...f.identity, sessionId: "saved-chat" },
      clientId: "original-client",
      submissionId: "saved",
      profileId: "saved-profile",
    };
    await f.journal.admit({ scope: saved, payload: { text: "saved question" } });
    await f.journal.conversation.appendRecord({
      ...saved,
      recordId: "user",
      kind: "user-message",
      content: { text: "saved question" },
    });
    const listed = async () =>
      (await f.peer.pageSessionCatalog?.(DEFAULT_SESSION_CATALOG_QUERY))?.sessions.map(
        (row) => row.identity.sessionId,
      );
    expect(await listed()).toEqual(["saved-chat"]);

    // The session the runtime is serving is never deleted.
    expect(await f.peer.deleteSession(f.identity.sessionId)).toMatchObject({ status: "refused" });
    expect(await listed()).toEqual(["saved-chat"]);

    // Models and plugins have no authority to delete.
    for (const principal of ["model", "plugin"] as const) {
      expect(await f.rpc(await f.connect(principal), { sessionId: "saved-chat" })).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
    }
    expect(await listed()).toEqual(["saved-chat"]);

    // A turn that never finished blocks deletion, with the reason shown to the person.
    expect(await f.peer.deleteSession("saved-chat")).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("not finished"),
    });
    expect(await listed()).toEqual(["saved-chat"]);

    await f.journal.conversation.completeSubmission(saved);
    expect(await f.peer.deleteSession("saved-chat")).toEqual({ status: "deleted" });
    expect(await listed()).toEqual([]);
  } finally {
    await f.close();
  }
}, 20000);
