import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { openJournal } from "../storage/journal.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sypi-recorded-message-search-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let providerCalls = 0;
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
        throw new Error("saved search must not call provider");
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  let request = 0;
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
  const identity = { ...workspace.runtime.projection.identity, sessionId: "active-profile" };
  async function save(
    sessionId: string,
    submissionId: string,
    text: string,
    kind: "user-message" | "assistant-message",
  ) {
    const scope = {
      identity: { ...identity, sessionId },
      clientId: "private-user",
      submissionId,
      profileId: `deleted-${sessionId}`,
    };
    await journal.admit({ scope, payload: { text: "saved request" } });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: kind === "user-message" ? "user" : "assistant",
      kind,
      content: { text },
      ...(kind === "assistant-message"
        ? {
            provider: {
              providerId: "offline",
              accountBindingId: "offline-account",
              opaque: { secret: "opaque-private" },
            },
          }
        : {}),
    });
    return scope;
  }
  return {
    identity,
    peer,
    journal,
    connect,
    save,
    rpc: async (connection: PrivateLocalConnection, params: ControlObject) =>
      parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest(
            "client.session.recorded.messages.search",
            `search-${++request}`,
            params,
          ),
        ),
      ),
    async close() {
      expect(providerCalls).toBe(0);
      await journal.close();
      for (const connection of connections) await connection.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("recorded message search is user-only and captures its collection scope", async () => {
  const f = await fixture();
  try {
    await f.save(
      "older-session",
      "older-request",
      "old needle from first session",
      "assistant-message",
    );
    const newer = await f.save(
      "newer-session",
      "newer-request",
      "new needle from second session",
      "user-message",
    );
    await f.save("case-session", "case-request", "Needle remains case sensitive", "user-message");
    const journalScope = {
      identity: newer.identity,
      clientId: newer.clientId,
      submissionId: newer.submissionId,
    };
    await f.journal.recordIntent(journalScope, "tool-call", { operation: "private-tool" });
    await f.journal.recordResult(journalScope, "tool-call", "completed");
    await f.journal.conversation.appendRecord({
      ...newer,
      recordId: "tool-result",
      effectId: "tool-call",
      kind: "tool-result",
      content: { text: "needle tool-only" },
    });
    const changed = await f.peer.createProfile("Current settings changed");
    if (changed.status !== "created") throw new Error("profile unavailable");
    await f.peer.selectProfile(changed.profile.id);

    const before = await f.journal.lastSequence();
    const page = await f.peer.searchRecordedMessages?.("needle");
    expect(page).toMatchObject({
      scope: { runtimeId: f.identity.runtimeId, historyId: f.identity.historyId },
      query: "needle",
      cursor: expect.any(String),
      nextCursor: null,
    });
    expect(
      page?.hits.map((hit) => [hit.identity.sessionId, hit.submissionId, hit.excerpt]),
    ).toEqual([
      ["newer-session", "newer-request", "new needle from second session"],
      ["older-session", "older-request", "old needle from first session"],
    ]);
    expect(BigInt(page?.hits[0]?.messageSequence ?? "0")).toBeGreaterThan(
      BigInt(page?.hits[1]?.messageSequence ?? "0"),
    );
    expect(JSON.stringify(page)).not.toContain("opaque-private");
    expect(JSON.stringify(page)).not.toContain("tool-only");
    expect(await f.journal.lastSequence()).toBe(before);

    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), { query: "needle" });
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      {},
      { query: "needle", runtimeId: "foreign" },
      { query: "needle", historyId: "foreign" },
      { query: "needle", clientId: "foreign" },
      { query: "needle", profileId: "foreign" },
      { query: "needle", sessionId: "foreign" },
      { query: "needle", namespace: "foreign" },
      { query: "" },
      { query: "   " },
      { query: "bad\0query" },
      { query: "x".repeat(257) },
      { query: "needle", cursor: "" },
      { query: "needle", cursor: "\n" },
      { query: "needle", cursor: "x".repeat(16_385) },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(invalid.kind === "response" && "error" in invalid && invalid.error.code).toBe(-32602);
    }
  } finally {
    await f.close();
  }
});
