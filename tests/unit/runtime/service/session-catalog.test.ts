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
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  notification,
  object,
  result as rpcResult,
} from "../../../helpers/service-provider-rpc.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { MAX_JOURNAL_DISCOVERY_RESULTS } from "../../../../packages/runtime/src/storage/journal/types.ts";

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
    const opened = (await peer.openWorkspace()).runtime;
    /** Runs one turn in the selected profile and returns the session it was recorded in. */
    const record = async (sequenceId: string) => {
      const terminal = notification(user, "runtime.session.terminal");
      const submitted = await rpc(user, "client.session.submit", {
        sequenceId,
        payload: { text: "Record this response." },
        selectionRevision: (rpcResult(await rpc(user, "client.runtime.open", {})) as ControlObject)[
          "selectionRevision"
        ],
      });
      expect(submitted.kind === "response" && "result" in submitted).toBe(true);
      const params = object((await terminal).params);
      expect(params["status"]).toBe("completed");
      return object(params["identity"])["sessionId"] as string;
    };
    const firstRun = await record("recorded-run");
    expect(firstRun).toBe(opened.session.id);
    const later = await peer.createProfile("Recorded second");
    if (later.status !== "created") throw new Error("profile was not created");
    // New profiles do not inherit a credential binding; bind before submitting.
    rpcResult(
      await rpc(user, "client.profile.authReferences.select", {
        profileId: later.profile.id,
        credentialReference: "offline-account",
        modelReference: "offline-binding",
      }),
    );
    rpcResult(await rpc(user, "client.profile.save", { profileId: later.profile.id }));
    await peer.selectProfile(later.profile.id);
    // This profile stays selected while every page is read, the other one's session included.
    const secondRun = await record("recorded-second");
    expect(secondRun).not.toBe(firstRun);
    // One session more than a page: the rest are saved directly, since only two are run.
    const seeded = Array.from(
      { length: MAX_JOURNAL_DISCOVERY_RESULTS - 1 },
      (_, index) => `recorded-${index}`,
    );
    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      await Promise.all(
        seeded.map((sessionId) =>
          journal.admit({
            scope: {
              identity: { ...opened.projection.identity, sessionId },
              clientId: "private-user",
              submissionId: sessionId,
            },
            payload: { text: "Saved request." },
          }),
        ),
      );
    } finally {
      await journal.close();
    }
    const sessions = [firstRun, secondRun, ...seeded];
    const unrecorded = await peer.createProfile("Not admitted");
    if (unrecorded.status !== "created") throw new Error("profile was not created");
    const profilesBefore = peer.listProfiles();
    expect(calls).toBe(2);
    for (const principal of ["model", "plugin"] as const) {
      const denied = await rpc(await connect(principal), "client.session.recorded.page", {});
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const invalidParams: ControlObject[] = [
      { runtimeId: "other" },
      { historyId: "other" },
      { clientId: "other" },
      { sessionId: sessions[0] ?? "other" },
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
    expect(first.sessions).toHaveLength(MAX_JOURNAL_DISCOVERY_RESULTS);
    expect(first.truncated).toBe(true);
    if (!first.nextCursor) throw new Error("missing continuation");
    const second = await peer.pageRecordedSessions(first.nextCursor);
    expect(await peer.pageRecordedSessions(first.nextCursor)).toEqual(second);
    expect(second.sessions).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(second.truncated).toBe(false);
    const identities = [...first.sessions, ...second.sessions];
    expect(identities.map((identity) => identity.sessionId).toSorted()).toEqual(
      sessions.toSorted(),
    );
    expect(new Set(identities.map((identity) => identity.runtimeId)).size).toBe(1);
    expect(new Set(identities.map((identity) => identity.historyId)).size).toBe(1);
    expect(await peer.pageRecordedSessions()).toEqual(first);
    expect(peer.listProfiles()).toEqual(profilesBefore);
    expect(calls).toBe(2);

    const identity = first.sessions[0];
    if (!identity) throw new Error("missing permitted identity");
    const malformed: ControlValue[] = [
      { sessions: [], nextCursor: null, truncated: false, output: "private" },
      { sessions: [], nextCursor: "cursor", truncated: false },
      {
        sessions: Array.from({ length: MAX_JOURNAL_DISCOVERY_RESULTS + 1 }, () => ({
          ...identity,
        })),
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
});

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
