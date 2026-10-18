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
  const root = mkdtempSync(join(tmpdir(), "sypi-recorded-admissions-"));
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
        throw new Error("metadata reads must not call provider");
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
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
  async function save(
    submissionId: string,
    options: {
      clientId?: string;
      sessionId?: string;
      canonical?: boolean;
      completed?: boolean;
    } = {},
  ) {
    const scope = {
      identity: { ...identity, sessionId: options.sessionId ?? identity.sessionId },
      clientId: options.clientId ?? "private-user",
      submissionId,
      profileId: "deleted-profile",
    };
    const admission = await journal.admit({ scope, payload: { text: "private request" } });
    if (options.canonical !== false)
      await journal.conversation.appendRecord({
        ...scope,
        recordId: "user",
        kind: "user-message",
        content: { text: "private content" },
      });
    if (options.completed) await journal.conversation.completeSubmission(scope);
    return admission;
  }
  let request = 0;
  return {
    identity,
    peer,
    journal,
    save,
    connect,
    rpc: async (connection: PrivateLocalConnection, params: ControlObject) =>
      parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest(
            "client.session.recorded.admissions.page",
            `admissions-${++request}`,
            params,
          ),
        ),
      ),
    close: async () => {
      expect(providerCalls).toBe(0);
      await journal.close();
      for (const connection of connections) await connection.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("recorded admission pages expose only user-verified saved metadata", async () => {
  const f = await fixture();
  try {
    await f.save("older", { completed: true });
    await f.save("newest");
    await f.save("journal-only", { canonical: false });
    await f.save("foreign-client", { clientId: "foreign" });
    await f.save("foreign-session", { sessionId: "other" });
    const before = await f.journal.lastSequence();
    const page = await f.peer.pageRecordedAdmissions?.(f.identity);
    expect(page).toMatchObject({
      identity: f.identity,
      metadataTiming: "current-records",
      nextCursor: null,
    });
    expect(page?.admissions.map((row) => row.submissionId)).toEqual(["newest", "older"]);
    expect(page?.admissions.map((row) => [row.profileId, row.completion])).toEqual([
      ["deleted-profile", "incomplete"],
      ["deleted-profile", "completed"],
    ]);
    expect(page?.cursor).toEqual(expect.any(String));
    // Metadata exists without any saved view; the independent text reader must still refuse it.
    expect(
      await f.peer.pageRecordedMessages?.(f.identity, { submissionId: "newest" }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      await f.peer.pageRecordedAdmissions?.({ ...f.identity, sessionId: "empty" }),
    ).toMatchObject({ admissions: [], nextCursor: null });
    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), { sessionId: "saved" });
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      {},
      { sessionId: "saved", profileId: "current" },
      { sessionId: "saved", clientId: "foreign" },
      { sessionId: "saved", runtimeId: "foreign" },
      { sessionId: "saved", historyId: "foreign" },
      { sessionId: "saved", cursor: "" },
      { sessionId: "saved", cursor: "\n" },
      { sessionId: "saved", cursor: "x".repeat(16385) },
      { sessionId: "x\0y" },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(invalid.kind === "response" && "error" in invalid && invalid.error.code).toBe(-32602);
    }
    await expect(f.peer.pageRecordedAdmissions?.(f.identity, "unsigned")).rejects.toThrow(
      "recorded admissions unavailable",
    );
    expect(await f.journal.lastSequence()).toBe(before);
  } finally {
    await f.close();
  }
});

it("recorded admission pages retain captured identity across profile changes", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 34; index++) await f.save(`saved-${index}`);
    const first = await f.peer.pageRecordedAdmissions?.(f.identity);
    if (!first?.nextCursor) throw new Error("expected continuation");
    expect(first.admissions).toHaveLength(32);
    const changed = await f.peer.createProfile("Changed current profile");
    if (changed.status !== "created") throw new Error("profile unavailable");
    await f.peer.selectProfile(changed.profile.id);
    await f.save("newer-than-cut");
    // This is continuation after an actual switch, not proof of concurrent request overlap.
    const continuation = await f.peer.pageRecordedAdmissions?.(f.identity, first.nextCursor);
    expect(continuation).toMatchObject({
      identity: f.identity,
      cursor: first.nextCursor,
      nextCursor: null,
    });
    expect(continuation?.admissions.map((row) => row.submissionId)).toEqual(["saved-1", "saved-0"]);
    expect(await f.peer.pageRecordedAdmissions?.(f.identity, first.cursor)).toEqual(first);
    await expect(
      f.peer.pageRecordedAdmissions?.({ ...f.identity, sessionId: "foreign" }, first.nextCursor),
    ).rejects.toThrow("recorded admissions unavailable");
    await expect(
      f.peer.pageRecordedAdmissions?.(f.identity, `${first.nextCursor}tampered`),
    ).rejects.toThrow("recorded admissions unavailable");
  } finally {
    await f.close();
  }
});
