import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { openJournal } from "../storage/journal.ts";
import { INITIAL_REQUEST_ID } from "../agent/file-turn.ts";
import { openSessionViewStore } from "../storage/session-views.ts";
import * as receiptStores from "../storage/usage-receipts.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sypi-saved-request-pages-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let providerCalls = 0;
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
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "generate-content",
      label: "Offline provider",
      credentialReference: "offline-account",
      modelReference: "offline-binding",
      selection: { accountId: "offline-account", apiKey: "dummy-key", model: "offline-model" },
      maxOutputTokens: 64,
      fetcher: async () => {
        providerCalls++;
        throw new Error("metadata must not call provider");
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
  async function connect(principal: "user" | "model" | "plugin") {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    connections.push(connection);
    return connection;
  }
  const user = await connect("user");
  const peer = createRemoteProfilePeer(user);
  const workspace = await peer.openWorkspace();
  const identity = { ...workspace.runtime.projection.identity, sessionId: "saved" };
  let number = 0;
  return {
    identity,
    peer,
    journal,
    views,
    connect,
    receiptReads: () => receiptReads,
    async save(submissionId: string, clientId = "private-user", sessionId = "saved") {
      const scope = { identity: { ...identity, sessionId }, clientId, submissionId };
      await journal.admit({ scope, payload: { text: "private request" } });
      return scope;
    },
    rpc: async (connection: PrivateLocalConnection, params: ControlObject) =>
      parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest("client.session.usage.requests.page", `page-${++number}`, params),
        ),
      ),
    async close() {
      await journal.close();
      for (const connection of connections) await connection.close();
      await application.close();
      spy.mockRestore();
      rmSync(root, { recursive: true, force: true });
      expect(providerCalls).toBe(0);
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
    expect(first.requests[0]?.submissionId).toBe("saved-65");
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
    expect(next?.requests.map((row) => row.submissionId)).toEqual(["saved-1", "saved-0"]);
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
