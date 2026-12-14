import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { result as rpcResult } from "../../../helpers/service-provider-rpc.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as Record<string, unknown>;
}

// 65 profiles, one recorded run each, to cross the 64-entry page: about 4.5 s alone and up to
// 13.5 s under eight parallel runs, since each profile step re-reads every saved profile.
it("private recorded-session pages preserve scope without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-catalog-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let calls = 0;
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
        calls++;
        return new Response(
          `data: ${JSON.stringify({
            candidates: [
              {
                index: 0,
                content: { role: "model", parts: [{ text: "Recorded." }] },
                finishReason: "STOP",
              },
            ],
          })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  });
  const clients: PrivateLocalConnection[] = [];
  let requestNumber = 0;
  async function connect(principal: "user" | "model" | "plugin") {
    const client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    clients.push(client);
    return client;
  }
  async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
    return parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `catalog-${++requestNumber}`, params)),
    );
  }
  try {
    const user = await connect("user");
    const peer = createRemoteProfilePeer(user);
    if (!peer.pageRecordedSessions) throw new Error("recorded session peer is unavailable");
    expect(await peer.pageRecordedSessions()).toEqual({
      sessions: [],
      nextCursor: null,
      truncated: false,
    });
    const profiles: string[] = [];
    for (let index = 0; index < 65; index++) {
      const created = await peer.createProfile(`Recorded ${index}`);
      if (created.status !== "created") throw new Error("profile was not created");
      profiles.push(created.profile.id);
      // New profiles do not inherit a credential binding; bind before submitting.
      rpcResult(
        await rpc(user, "client.profile.authReferences.select", {
          profileId: created.profile.id,
          credentialReference: "offline-account",
          modelReference: "offline-binding",
        }),
      );
      rpcResult(await rpc(user, "client.profile.save", { profileId: created.profile.id }));
      const selected = await peer.selectProfile(created.profile.id);
      const projection = object(parseControlFrame(selected.snapshotFrame).value);
      const recent = projection["recent"];
      if (!Array.isArray(recent)) throw new Error("missing ready execution");
      object(object(object(recent.at(-1))["event"])["execution"]);
      const listener: { unsubscribe?: () => void } = {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      const terminal = new Promise<unknown>((resolve, reject) => {
        listener.unsubscribe = user.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
            resolve(envelope.params);
        });
        timer = setTimeout(() => reject(new Error("terminal notification unavailable")), 4_000);
      });
      try {
        const submitted = await rpc(user, "client.session.submit", {
          sequenceId: `recorded-${index}`,
          payload: { text: "Record this response." },
          selectionRevision: (
            rpcResult(await rpc(user, "client.runtime.open", {})) as ControlObject
          )["selectionRevision"],
        });
        expect(submitted.kind === "response" && "result" in submitted).toBe(true);
        expect(object(await terminal)["status"]).toBe("completed");
      } finally {
        listener.unsubscribe?.();
        if (timer !== undefined) clearTimeout(timer);
      }
    }
    const unrecorded = await peer.createProfile("Not admitted");
    if (unrecorded.status !== "created") throw new Error("profile was not created");
    const profilesBefore = peer.listProfiles();
    expect(calls).toBe(65);
    for (const principal of ["model", "plugin"] as const) {
      const denied = await rpc(await connect(principal), "client.session.recorded.page", {});
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const invalidParams: ControlObject[] = [
      { runtimeId: "other" },
      { historyId: "other" },
      { clientId: "other" },
      { sessionId: profiles[0] ?? "other" },
      { cursor: "" },
      { cursor: 1 },
    ];
    for (const params of invalidParams) {
      const denied = await rpc(user, "client.session.recorded.page", params);
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32602);
    }
    const invalid = await rpc(user, "client.session.recorded.page", { cursor: "invalid" });
    expect(invalid.kind === "response" && "error" in invalid).toBe(true);
    const first = await peer.pageRecordedSessions();
    expect(first.sessions).toHaveLength(64);
    expect(first.truncated).toBe(true);
    if (!first.nextCursor) throw new Error("missing continuation");
    const second = await peer.pageRecordedSessions(first.nextCursor);
    expect(await peer.pageRecordedSessions(first.nextCursor)).toEqual(second);
    expect(second.sessions).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(second.truncated).toBe(false);
    const identities = [...first.sessions, ...second.sessions];
    expect(identities.map((identity) => identity.sessionId).toSorted()).toEqual(
      profiles.toSorted(),
    );
    expect(new Set(identities.map((identity) => identity.runtimeId)).size).toBe(1);
    expect(new Set(identities.map((identity) => identity.historyId)).size).toBe(1);
    expect(await peer.pageRecordedSessions()).toEqual(first);
    expect(peer.listProfiles()).toEqual(profilesBefore);
    expect(calls).toBe(65);

    const identity = first.sessions[0];
    if (!identity) throw new Error("missing permitted identity");
    const malformed: ControlValue[] = [
      { sessions: [], nextCursor: null, truncated: false, output: "private" },
      { sessions: [], nextCursor: "cursor", truncated: false },
      {
        sessions: Array.from({ length: 65 }, () => ({ ...identity })),
        nextCursor: null,
        truncated: false,
      },
      { sessions: [{ ...identity, transcript: "private" }], nextCursor: null, truncated: false },
      { sessions: [{ ...identity }, { ...identity }], nextCursor: null, truncated: false },
      { sessions: [{ ...identity, runtimeId: "" }], nextCursor: null, truncated: false },
      {
        sessions: [{ ...identity }, { ...identity, runtimeId: "other", sessionId: "other" }],
        nextCursor: null,
        truncated: false,
      },
    ];
    for (const result of malformed) {
      const broken = createRemoteProfilePeer({
        sendFrame: async (frame) => {
          const request = parseRpcEnvelope(frame);
          if (request.kind !== "request") throw new Error("expected request");
          return encodeRpcResponse(request.id, { result });
        },
        onFrame: () => () => {},
        close: async () => {},
      });
      await expect(broken.pageRecordedSessions?.()).rejects.toThrow("private runtime returned");
    }
  } finally {
    for (const client of clients) await client.close();
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);

it("private user session metadata cannot be changed by model or plugin principals", async () => {
  const f = await recordedServiceFixture("session-metadata", "client.session.metadata.update");
  try {
    if (!f.peer.pageSessionCatalog || !f.peer.updateSessionMetadata || !f.peer.getSessionMetadata)
      throw new Error("session catalogue peer unavailable");
    const identity = { ...f.identity, sessionId: "recorded-metadata" };
    const target = {
      identity,
      clientId: "original-client",
      submissionId: "saved",
      profileId: "saved-profile",
    };
    await f.journal.admit({ scope: target, payload: { text: "do not send this to a provider" } });
    await f.journal.conversation.appendRecord({
      ...target,
      recordId: "user",
      kind: "user-message",
      content: { text: "retained private content" },
    });
    await f.journal.recordIntent(target, "unknown", { operation: "never replay" });
    const sequence = await f.journal.lastSequence();
    const before = await f.journal.readSubmission(target);
    const params = {
      sessionId: identity.sessionId,
      expectedRevision: "0",
      values: { title: "Named session", pinned: true, archived: false },
    };
    for (const principal of ["model", "plugin"] as const) {
      const connection = await f.connect(principal);
      expect(await f.rpc(connection, params)).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
      expect(
        parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest("client.session.catalog.page", `catalogue-${principal}`, {
              query: { ...DEFAULT_SESSION_CATALOG_QUERY },
            }),
          ),
        ),
      ).toMatchObject({ kind: "response", error: { code: -32001 } });
    }
    for (const principal of ["model", "plugin"] as const) {
      const connection = await f.connect(principal);
      expect(
        parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest("client.session.metadata.get", `metadata-read-${principal}`, {
              sessionId: identity.sessionId,
            }),
          ),
        ),
      ).toMatchObject({ kind: "response", error: { code: -32001 } });
    }
    const first = await f.peer.pageSessionCatalog(DEFAULT_SESSION_CATALOG_QUERY);
    expect(
      first.sessions.map((row) => ({ identity: row.identity, metadata: row.metadata })),
    ).toEqual([
      { identity, metadata: { title: null, pinned: false, archived: false, revision: "0" } },
    ]);
    const user = await f.connect("user");
    expect(await f.rpc(user, { ...params, runtimeId: "foreign" })).toMatchObject({
      kind: "response",
      error: { code: -32602 },
    });
    expect(await f.peer.updateSessionMetadata(identity.sessionId, "0", params.values)).toEqual({
      status: "updated",
      metadata: { title: "Named session", pinned: true, archived: false, revision: "1" },
    });
    expect(
      await f.peer.updateSessionMetadata(identity.sessionId, "0", {
        title: "Overwrite",
        pinned: false,
        archived: true,
      }),
    ).toEqual({
      status: "conflict",
      metadata: { title: "Named session", pinned: true, archived: false, revision: "1" },
    });
    const named = await f.peer.pageSessionCatalog({
      ...DEFAULT_SESSION_CATALOG_QUERY,
      title: "NAMED",
      pinnedOnly: true,
    });
    expect(named.sessions.map((row) => row.identity)).toEqual([identity]);
    expect(JSON.stringify(named)).not.toContain("retained private content");
    const archived = await f.peer.updateSessionMetadata(identity.sessionId, "1", {
      title: "Named session",
      pinned: true,
      archived: true,
    });
    expect(archived.status).toBe("updated");
    expect((await f.peer.pageSessionCatalog(DEFAULT_SESSION_CATALOG_QUERY)).sessions).toEqual([]);
    expect(
      (
        await f.peer.pageSessionCatalog({ ...DEFAULT_SESSION_CATALOG_QUERY, view: "archived" })
      ).sessions.map((row) => row.identity),
    ).toEqual([identity]);
    expect(await f.peer.getSessionMetadata(identity.sessionId)).toEqual({
      title: "Named session",
      pinned: true,
      archived: true,
      revision: "2",
    });
    expect(await f.journal.lastSequence()).toBe(sequence);
    expect(await f.journal.readSubmission(target)).toEqual(before);
    expect(
      (
        await f.journal.pageSessionCatalog(
          { runtimeId: identity.runtimeId, historyId: identity.historyId, clientId: null },
          { ...DEFAULT_SESSION_CATALOG_QUERY, view: "archived" },
        )
      ).sessions[0]?.metadata,
    ).toEqual({ title: "Named session", pinned: true, archived: true, revision: "2" });
  } finally {
    await f.close();
  }
});
