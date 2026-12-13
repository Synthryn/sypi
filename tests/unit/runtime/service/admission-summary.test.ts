import { reduceToLegacyJournalV1 } from "../../../helpers/legacy-journal.ts";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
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
  openJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { openUsageReceiptStore } from "../../../../packages/runtime/src/storage/usage-receipts.ts";
import { openContributorReceiptStore } from "../../../../packages/runtime/src/storage/contributor-receipts.ts";
import { reportedUsage } from "../../../../packages/runtime/src/usage/reported.ts";
import { requestContributor } from "../../../../packages/runtime/src/usage/contributors.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

it("private admission metadata remains scoped and cannot authorize work", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admission-metadata-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let providerCalls = 0;
  let holdMetadata = false;
  let release: (() => void) | undefined;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const original = Reflect.get(Worker.prototype, "postMessage");
  const barrier = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
    this: Worker,
    message,
    ...args
  ) {
    if (holdMetadata && message.type === "admission-metadata") {
      holdMetadata = false;
      release = () => original.call(this, message, ...args);
      reached();
      return;
    }
    return original.call(this, message, ...args);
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
        throw new Error("metadata must not request a provider");
      },
    },
  });
  const clients: PrivateLocalConnection[] = [];
  const path = join(stateDirectory, "journal.sqlite");
  const journal = await openJournal(path);
  let database: DatabaseSync | undefined;
  let requestNumber = 0;
  async function connect(principal: "user" | "model" | "plugin") {
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    clients.push(client);
    return client;
  }
  async function rpc(client: PrivateLocalConnection, params: ControlObject) {
    return parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest(
          "client.session.admission.metadata.get",
          `metadata-${++requestNumber}`,
          params,
        ),
      ),
    );
  }
  try {
    const user = await connect("user");
    const peer = createRemoteProfilePeer(user);
    const selected = await peer.openWorkspace();
    const profileId = selected.runtime.profile.id;
    const identity = selected.runtime.projection.identity;
    const scope: ConversationScope = {
      identity,
      clientId: "private-user",
      submissionId: "known",
      profileId,
    };
    const admission = await journal.admit({ scope, payload: { text: "Stored fixture" } });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user-known",
      kind: "user-message",
      content: { text: "Stored fixture" },
    });
    const journalScope = { identity, clientId: scope.clientId, submissionId: scope.submissionId };
    const effectId = "metadata-fixture-request";
    const intent = await journal.recordIntent(journalScope, effectId, {
      request: "synthetic fixture",
    });
    const contributorStore = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    const contributorObservation = {
      scope: journalScope,
      effectId,
      intentSequence: intent.sequence,
      contributors: [requestContributor("user-message", "generate-content", 0)],
    };
    contributorStore.record(contributorObservation);
    const effectResult = await journal.recordResult(journalScope, effectId, "completed");
    const usageStore = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const usageObservation = {
      scope: journalScope,
      effectId,
      resultSequence: effectResult.sequence,
      call: reportedUsage("generate-content", 1, {
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
      }),
    };
    usageStore.record(usageObservation);
    expect(contributorStore.read(contributorObservation)).toEqual({
      status: "available",
      contributors: contributorObservation.contributors,
    });
    expect(usageStore.read(usageObservation)).toEqual({
      status: "present",
      call: usageObservation.call,
    });
    const receiptBytes = () =>
      ["usage-receipts", "contributor-receipts"].map((name) => {
        const directory = join(stateDirectory, name);
        const files = readdirSync(directory).toSorted();
        expect(files.some((file) => file.endsWith(".json"))).toBe(true);
        return files.map((file) => {
          const bytes = readFileSync(join(directory, file));
          expect(bytes.length).toBeGreaterThan(0);
          return { directory: name, file, bytes };
        });
      });
    const receipts = receiptBytes();
    if (!peer.getAdmissionMetadata) throw new Error("admission metadata peer unavailable");
    const readMetadata = peer.getAdmissionMetadata.bind(peer);
    const read = (id = "known") => readMetadata(id);
    expect(await read()).toEqual({
      status: "available",
      timing: "current-record",
      submissionId: "known",
      admissionSequence: admission.sequence,
      completion: "incomplete",
      profileId,
    });
    expect(await journal.conversation.completeSubmission(scope)).toBe(true);
    expect(await read()).toMatchObject({ completion: "completed" });
    const newer = { ...scope, submissionId: "newer-incomplete" };
    await journal.admit({ scope: newer, payload: { text: "Newer fixture" } });
    await journal.conversation.appendRecord({
      ...newer,
      recordId: "newer-user",
      kind: "user-message",
      content: { text: "Newer fixture" },
    });
    expect(await read("newer-incomplete")).toMatchObject({
      submissionId: "newer-incomplete",
      completion: "incomplete",
    });
    const only = { ...scope, submissionId: "journal-only" };
    await journal.admit({ scope: only, payload: { text: "No marker" } });
    expect(await read("journal-only")).toMatchObject({ completion: "unavailable" });
    expect(await read("missing")).toEqual({ status: "unavailable" });
    // Another client instance of the same authenticated owner shares saved records.
    const otherInstance = { ...scope, submissionId: "other-instance", clientId: "other" };
    await journal.admit({ scope: otherInstance, payload: { text: "Other instance" } });
    expect(await read("other-instance")).toMatchObject({
      status: "available",
      submissionId: "other-instance",
      completion: "unavailable",
    });
    for (const foreign of [
      { ...scope, submissionId: "foreign-runtime", identity: { ...identity, runtimeId: "other" } },
      { ...scope, submissionId: "foreign-history", identity: { ...identity, historyId: "other" } },
      { ...scope, submissionId: "foreign-session", identity: { ...identity, sessionId: "other" } },
    ]) {
      await journal.admit({ scope: foreign, payload: { text: "Foreign" } });
      expect(await read(foreign.submissionId)).toEqual({ status: "unavailable" });
    }
    const wrongProfile = { ...scope, submissionId: "wrong-profile", profileId: "other" };
    await journal.admit({ scope: wrongProfile, payload: { text: "Other profile" } });
    await journal.conversation.appendRecord({
      ...wrongProfile,
      recordId: "wrong-user",
      kind: "user-message",
      content: { text: "Other profile" },
    });
    await expect(read("wrong-profile")).rejects.toThrow(
      "private runtime request failed without changing caller authority",
    );
    for (const principal of ["model", "plugin"] as const) {
      const result = await rpc(await connect(principal), { submissionId: "known" });
      expect(result.kind === "response" && "error" in result && result.error.code).toBe(-32001);
    }
    // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid parameters.
    for (const params of [
      {},
      { submissionId: "" },
      { submissionId: 1 },
      ...["profileId", "sessionId", "runtimeId", "historyId", "clientId", "execution"].map(
        (key) => ({ submissionId: "known", [key]: "other" }),
      ),
    ]) {
      const result = await rpc(user, params);
      expect(result.kind === "response" && "error" in result && result.error.code).toBe(-32602);
    }
    const openedDatabase = new DatabaseSync(path);
    database = openedDatabase;
    const schema = () =>
      openedDatabase.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY name").all();
    const persisted = () =>
      [
        "journal_meta",
        "journal_submissions",
        "journal_events",
        "journal_effects",
        "conversation_meta_v1",
        "conversation_submissions_v1",
        "conversation_records_v1",
        "conversation_cuts_v1",
      ].map((table) => openedDatabase.prepare(`SELECT * FROM ${table}`).all());
    const beforeSchema = schema();
    const beforeData = persisted();
    await read();
    await read("journal-only");
    await read("missing");
    expect(schema()).toEqual(beforeSchema);
    expect(persisted()).toEqual(beforeData);
    expect(receiptBytes()).toEqual(receipts);
    const lossless = "9007199254740993123456789";
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = ? WHERE submission_id = 'known'",
      )
      .run(lossless);
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET admission_sequence = ? WHERE submission_id = 'known'",
      )
      .run(lossless);
    expect(await read()).toMatchObject({ admissionSequence: lossless, completion: "completed" });
    database
      .prepare(
        "UPDATE journal_submissions SET admission_sequence = ? WHERE submission_id = 'known'",
      )
      .run(admission.sequence);
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET admission_sequence = '999' WHERE submission_id = 'known'",
      )
      .run();
    await expect(read()).rejects.toThrow(
      "private runtime request failed without changing caller authority",
    );
    database
      .prepare(
        "UPDATE conversation_submissions_v1 SET admission_sequence = ? WHERE submission_id = 'known'",
      )
      .run(admission.sequence);
    database.exec("PRAGMA ignore_check_constraints = ON");
    database
      .prepare("UPDATE conversation_submissions_v1 SET completed = 2 WHERE submission_id = 'known'")
      .run();
    await expect(read()).rejects.toThrow(
      "private runtime request failed without changing caller authority",
    );
    database
      .prepare("UPDATE conversation_submissions_v1 SET completed = 1 WHERE submission_id = 'known'")
      .run();
    database.exec("PRAGMA ignore_check_constraints = OFF");

    const second = await peer.createProfile("Other selected profile");
    if (second.status !== "created") throw new Error("profile creation unavailable");
    // Another window's selection never changes the profile this window's reads are about.
    await createRemoteProfilePeer(await connect("user")).selectProfile(second.profile.id);
    expect(await read()).toMatchObject({ completion: "completed", profileId });
    await peer.selectProfile(profileId);
    expect(await read()).toMatchObject({ completion: "completed", profileId });
    await peer.selectProfile(second.profile.id);
    expect(await read()).toEqual({ status: "unavailable" });
    await peer.selectProfile(profileId);
    const good = await read();
    const permittedPeer = createRemoteProfilePeer({
      sendFrame: async (frame) => {
        const request = parseRpcEnvelope(frame);
        if (request.kind !== "request") throw new Error("expected request");
        if (request.method === "client.runtime.open") return user.sendFrame(frame);
        return encodeRpcResponse(request.id, { result: good });
      },
      onFrame: () => () => {},
      close: async () => {},
    });
    await permittedPeer.openWorkspace();
    if (!permittedPeer.getAdmissionMetadata) throw new Error("admission metadata peer unavailable");
    expect(await permittedPeer.getAdmissionMetadata("known")).toEqual(good);
    const malformed: ControlValue[] = [
      { ...good, transcript: "private" },
      { ...good, submissionId: "other" },
      { ...good, admissionSequence: "0" },
      { ...good, admissionSequence: "01" },
      { ...good, admissionSequence: 1 },
      { ...good, profileId: "other" },
      { ...good, completion: "live" },
      { ...good, completion: ["completed"] },
      { ...good, completion: ["incomplete"] },
      { ...good, completion: ["unavailable"] },
      { ...good, completion: "unavailable" },
      { status: "unavailable", profileId },
    ];
    for (const result of malformed) {
      const broken = createRemoteProfilePeer({
        sendFrame: async (frame) => {
          const request = parseRpcEnvelope(frame);
          if (request.kind !== "request") throw new Error("expected request");
          if (request.method === "client.runtime.open") return user.sendFrame(frame);
          return encodeRpcResponse(request.id, { result });
        },
        onFrame: () => () => {},
        close: async () => {},
      });
      await broken.openWorkspace();
      if (!broken.getAdmissionMetadata) throw new Error("admission metadata peer unavailable");
      await expect(broken.getAdmissionMetadata("known")).rejects.toThrow(
        "private runtime returned invalid admission metadata",
      );
    }
    holdMetadata = true;
    try {
      const pending = read();
      await held;
      // Another window deleting this window's profile moves it while the read is in flight.
      await createRemoteProfilePeer(await connect("user")).deleteProfile(profileId);
      if (!release) throw new Error("admission metadata barrier did not capture its request");
      release();
      expect(await pending).toEqual({ status: "unavailable" });
    } finally {
      holdMetadata = false;
    }
    // The unchanged open gate accepts the same persisted format after metadata reads.
    const reopened = await openJournal(path);
    await reopened.close();
    expect(receiptBytes()).toEqual(receipts);
    expect(providerCalls).toBe(0);

    const legacyPath = join(root, "legacy.sqlite");
    const fresh = await openJournal(legacyPath);
    await fresh.admit({ scope, payload: { text: "Legacy fixture" } });
    await fresh.close();
    reduceToLegacyJournalV1(legacyPath);
    const legacyDatabase = new DatabaseSync(legacyPath);
    try {
      const legacy = await openJournal(legacyPath);
      const legacySchema = legacyDatabase
        .prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY name")
        .all();
      try {
        const sequence = await legacy.lastSequence();
        const oldRead = await legacy.readSubmission(scope);
        expect(await legacy.readAdmissionMetadata(scope)).toEqual({
          admissionSequence: "1",
          completion: "unavailable",
        });
        expect(await legacy.lastSequence()).toBe(sequence);
        expect(await legacy.readSubmission(scope)).toEqual(oldRead);
        expect(
          legacyDatabase.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY name").all(),
        ).toEqual(legacySchema);
      } finally {
        await legacy.close();
      }
      const legacyReopened = await openJournal(legacyPath);
      await legacyReopened.close();
    } finally {
      legacyDatabase.close();
    }
  } finally {
    database?.close();
    await journal.close();
    for (const client of clients) await client.close();
    await application.close();
    barrier.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
