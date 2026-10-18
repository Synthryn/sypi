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
import type { SessionFilter } from "../storage/session-filter-pages.ts";
import { openJournal } from "../storage/journal.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sypi-recorded-session-filters-"));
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
        throw new Error("saved session filters must not call provider");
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
  const identity = workspace.runtime.projection.identity;
  async function save(
    sessionId: string,
    submissionId: string,
    profileId: string,
    recovery: "pending" | "outcome-unknown" | "completed" | "terminal" = "pending",
    options: { readonly canonical?: boolean; readonly clientId?: string } = {},
  ) {
    const scope = {
      identity: { ...identity, sessionId },
      clientId: options.clientId ?? "private-user",
      submissionId,
      profileId,
    };
    await journal.admit({ scope, payload: { text: "saved request" } });
    if (options.canonical !== false)
      await journal.conversation.appendRecord({
        ...scope,
        recordId: "user",
        kind: "user-message",
        content: { text: `private ${submissionId}` },
      });
    if (recovery !== "pending") {
      await journal.recordIntent(scope, "saved-effect", { operation: "private" });
      if (recovery === "completed") await journal.recordResult(scope, "saved-effect", "completed");
      if (recovery === "terminal") await journal.recordResult(scope, "saved-effect", "failed");
    }
    const admission = await journal.readSubmission(scope);
    if (!admission) throw new Error("saved admission unavailable");
    return admission.admissionSequence;
  }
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
            "client.session.recorded.filtered.page",
            `filtered-${++request}`,
            params,
          ),
        ),
      ),
    close: async () => {
      await journal.close();
      for (const connection of connections) await connection.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
      expect(providerCalls).toBe(0);
    },
  };
}

function failureCode(value: unknown): number | undefined {
  if (value === null || typeof value !== "object" || !("error" in value)) return undefined;
  const error = value.error;
  return error !== null && typeof error === "object" && "code" in error
    ? (error.code as number)
    : undefined;
}

it("filtered recorded-session pages return current latest user metadata only", async () => {
  const f = await fixture();
  try {
    await f.save("session-z", "request-z", "saved-z");
    await f.save("session-a", "request-old", "old-profile");
    const latestSequence = await f.save(
      "session-a",
      "request-new",
      "latest-profile",
      "outcome-unknown",
    );
    await f.save("session-m", "request-m", " saved-é ", "completed");
    await f.save("session-t", "request-t", "saved-t", "terminal");
    await f.save("session-y", "request-null", "deleted-profile", "pending", {
      canonical: false,
    });
    await f.save("foreign-session", "foreign-request", "foreign-profile", "pending", {
      clientId: "another-client",
    });

    const beforeRead = await f.journal.lastSequence();
    const read = f.peer.pageFilteredRecordedSessions?.bind(f.peer);
    if (!read) throw new Error("filtered recorded sessions unavailable");
    const all = await read({ profileId: null, recovery: null });
    expect(all).toMatchObject({
      scope: { runtimeId: f.identity.runtimeId, historyId: f.identity.historyId },
      filter: { profileId: null, recovery: null },
      metadataTiming: "current-records",
      nextCursor: null,
    });
    expect(
      all.sessions.map((row) => [
        row.identity.sessionId,
        row.submissionId,
        row.admissionSequence,
        row.profileId,
        row.recovery,
      ]),
    ).toEqual([
      ["session-z", "request-z", expect.any(String), "saved-z", "pending"],
      ["session-y", "request-null", expect.any(String), null, "pending"],
      ["session-t", "request-t", expect.any(String), "saved-t", "terminal"],
      ["session-m", "request-m", expect.any(String), " saved-é ", "completed"],
      ["session-a", "request-new", latestSequence, "latest-profile", "outcome-unknown"],
    ]);
    expect(all.sessions.every((row) => row.identity.runtimeId === f.identity.runtimeId)).toBe(true);
    expect(JSON.stringify(all)).not.toContain("private request");
    expect(JSON.stringify(all)).not.toContain("private request-new");

    expect((await read({ profileId: "old-profile", recovery: null })).sessions).toEqual([]);
    expect(
      (await read({ profileId: " saved-é ", recovery: null })).sessions.map(
        (row) => row.identity.sessionId,
      ),
    ).toEqual(["session-m"]);
    expect(
      (await read({ profileId: null, recovery: "outcome-unknown" })).sessions.map(
        (row) => row.identity.sessionId,
      ),
    ).toEqual(["session-a"]);
    expect(
      (await read({ profileId: null, recovery: "pending" })).sessions.map((row) => [
        row.identity.sessionId,
        row.profileId,
      ]),
    ).toEqual([
      ["session-z", "saved-z"],
      ["session-y", null],
    ]);

    const selected = await f.peer.createProfile("Current profile must not replace saved metadata");
    if (selected.status !== "created") throw new Error("profile unavailable");
    await f.peer.selectProfile(selected.profile.id);
    expect(
      (await read({ profileId: null, recovery: null })).sessions.map((row) => [
        row.identity.sessionId,
        row.profileId,
      ]),
    ).toEqual([
      ["session-z", "saved-z"],
      ["session-y", null],
      ["session-t", "saved-t"],
      ["session-m", " saved-é "],
      ["session-a", "latest-profile"],
    ]);
    expect(await f.journal.lastSequence()).toBe(beforeRead);
  } finally {
    await f.close();
  }
});

it("filtered recorded-session cursors preserve the admission cut and reject foreign callers", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 33; index++)
      await f.save(
        `session-${String(index).padStart(2, "0")}`,
        `request-${index}`,
        "saved-profile",
      );
    const read = f.peer.pageFilteredRecordedSessions?.bind(f.peer);
    if (!read) throw new Error("filtered recorded sessions unavailable");
    const filter = { profileId: null, recovery: null } satisfies SessionFilter;
    const first = await read(filter);
    expect(first.sessions).toHaveLength(32);
    const nextCursor = first.nextCursor;
    if (!nextCursor) throw new Error("expected a filtered session continuation");
    expect(first.sessions[0]?.identity.sessionId).toBe("session-32");

    await f.save("session-99", "request-late", "late-profile");
    const afterInsert = await f.journal.lastSequence();
    const continuation = await read(filter, nextCursor);
    expect(continuation).toMatchObject({
      scope: first.scope,
      filter,
      cursor: nextCursor,
      nextCursor: null,
    });
    expect(continuation.sessions.map((row) => row.identity.sessionId)).toEqual(["session-00"]);
    expect(await read(filter, first.cursor)).toEqual(first);
    await expect(read({ profileId: "saved-profile", recovery: null }, nextCursor)).rejects.toThrow(
      "recorded session filters unavailable",
    );
    await expect(read(filter, `${nextCursor}tampered`)).rejects.toThrow(
      "recorded session filters unavailable",
    );

    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), { filter });
      expect(failureCode(denied)).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      {},
      { filter, runtimeId: "foreign" },
      { filter, historyId: "foreign" },
      { filter, clientId: "foreign" },
      { filter, sessionId: "foreign" },
      { filter, namespace: "foreign" },
      { filter, profileId: "foreign" },
      { filter: { profileId: null } },
      { filter: { profileId: null, recovery: "running" } },
      { filter: { profileId: "bad\0profile", recovery: null } },
      { filter: { profileId: "x".repeat(257), recovery: null } },
      { filter: { profileId: "é".repeat(129), recovery: null } },
      { filter: { ...filter, private: true } },
      { filter, cursor: "" },
      { filter, cursor: "\n" },
      { filter, cursor: "x".repeat(16_385) },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(failureCode(invalid)).toBe(-32602);
    }
    expect(await f.journal.lastSequence()).toBe(afterInsert);
  } finally {
    await f.close();
  }
});
