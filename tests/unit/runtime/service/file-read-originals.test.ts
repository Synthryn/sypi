import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import type * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const readBarrier = vi.hoisted(() => ({
  path: "",
  producerPath: "",
  producerOpens: 0,
  remaining: 0,
  entered: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[0] === readBarrier.producerPath) readBarrier.producerOpens++;
      if (args[0] === readBarrier.path && readBarrier.remaining > 0) {
        readBarrier.remaining--;
        if (readBarrier.remaining === 0) readBarrier.path = "";
        readBarrier.entered?.();
        await readBarrier.gate;
      }
      return actual.open(...args);
    },
  };
});

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("expected nonempty text");
  return value;
}
let request = 0;
async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `original-${++request}`, params)),
  );
}
async function result(client: PrivateLocalConnection, method: string, params: ControlObject) {
  const envelope = await rpc(client, method, params);
  if (envelope.kind !== "response" || "error" in envelope) throw new Error("request failed");
  return object(envelope.result);
}
const event = (type: string, fields: ControlObject) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  // Newest first: a held read must be released before the application drains.
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A running application whose one turn read notes.txt whole and in part, both retained. */
async function retainedRead() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-original-read-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const upstreamText = "é retained é" + "x".repeat(9000);
  const producerPath = join(workspaceDirectory, "notes.txt");
  writeFileSync(producerPath, upstreamText);
  readBarrier.producerPath = producerPath;
  readBarrier.producerOpens = 0;
  let providerRequests = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [
      { id: "read", directory: ".", operations: ["read"] },
      { id: "edit-only", directory: ".", operations: ["edit"] },
    ],
    provider: {
      kind: "responses",
      label: "Offline read",
      credentialReference: "offline-credential",
      modelReference: "offline-model",
      selection: { accountId: "offline", apiKey: "synthetic-key", model: "offline" },
      toolDescriptions: { read: "Read the permitted file." },
      fetcher: async () => {
        providerRequests++;
        const id = `offline-${providerRequests}`;
        const itemId = `${id}-item`;
        let item: ControlObject;
        let body: string;
        if (providerRequests <= 2) {
          const args = JSON.stringify({
            path: "notes.txt",
            ...(providerRequests === 2 ? { range: { offset: 3, length: 8 } } : {}),
          });
          item = {
            id: itemId,
            type: "function_call",
            call_id: providerRequests === 1 ? "read-once" : "range-once",
            name: "read",
            arguments: args,
          };
          body =
            event("response.output_item.added", {
              response_id: id,
              output_index: 0,
              item: { ...item, arguments: "" },
            }) +
            event("response.function_call_arguments.delta", {
              response_id: id,
              output_index: 0,
              item_id: itemId,
              delta: args,
            }) +
            event("response.function_call_arguments.done", {
              response_id: id,
              output_index: 0,
              item_id: itemId,
              arguments: args,
            });
        } else {
          item = {
            id: itemId,
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "Read complete." }],
          };
          body =
            event("response.output_item.added", {
              response_id: id,
              output_index: 0,
              item: { id: itemId, type: "message", role: "assistant", content: [] },
            }) +
            event("response.output_text.delta", {
              response_id: id,
              output_index: 0,
              content_index: 0,
              item_id: itemId,
              delta: "Read complete.",
            }) +
            event("response.output_text.done", {
              response_id: id,
              output_index: 0,
              content_index: 0,
              item_id: itemId,
              text: "Read complete.",
            });
        }
        body +=
          event("response.output_item.done", { response_id: id, output_index: 0, item }) +
          event("response.completed", {
            response_id: id,
            response: { id, status: "completed", output: [item] },
          });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const connect = async (principal: "user" | "model" | "plugin") => {
    const connection = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    connections.push(connection);
    return connection;
  };
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  cleanups.push(async () => {
    readBarrier.producerPath = "";
    readBarrier.path = "";
    readBarrier.remaining = 0;
    readBarrier.entered = undefined;
    readBarrier.gate = undefined;
    await journal?.close();
    for (const connection of connections) await connection.close();
    await application.waitForActiveDispatches();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  });
  const user = await connect("user");
  const control = await connect("user");
  const rangeConnection = await connect("user");
  const peer = createRemoteProfilePeer(user);
  if (!peer.getSessionOriginal) throw new Error("missing retained-original client capability");
  const readOriginal = peer.getSessionOriginal.bind(peer);
  if (!peer.getSessionOriginalRange)
    throw new Error("missing retained-original range client capability");
  const readOriginalRange = peer.getSessionOriginalRange.bind(peer);
  const rangePeer = createRemoteProfilePeer(rangeConnection);
  if (!rangePeer.getSessionOriginalRange)
    throw new Error("missing retained-original range client capability");
  const readOriginalRangeDuringBarrier = rangePeer.getSessionOriginalRange.bind(rangePeer);
  const opened = await result(user, "client.runtime.open", {});
  const projection = object(parseControlFrame(Buffer.from(text(opened["frame"]))).value);
  const identity = object(projection["identity"]);
  const recent = projection["recent"];
  if (!Array.isArray(recent)) throw new Error("missing ready execution");
  const execution = object(object(object(recent.at(-1))["event"])["execution"]);
  // File reads require explicit consent; configured grants alone do not supply it.
  await confirmReadConsent(stateDirectory, workspaceDirectory, text(execution["profileId"]));
  let terminalResolve!: (value: ControlObject) => void;
  const terminal = new Promise<ControlObject>((resolve) => {
    terminalResolve = resolve;
  });
  const detach = user.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
      terminalResolve(object(envelope.params));
  });
  try {
    expect(
      await result(user, "client.session.submit", {
        sequenceId: "read",
        payload: { text: "Read the file once." },
        selectionRevision: opened["selectionRevision"],
      }),
    ).toMatchObject({ status: "admitted" });
    expect(await terminal).toMatchObject({
      submissionId: "read",
      status: "completed",
      identity,
    });
    expect(providerRequests).toBe(3);
  } finally {
    detach();
  }
  const scope: JournalScope = {
    identity: {
      runtimeId: text(identity["runtimeId"]),
      historyId: text(identity["historyId"]),
      sessionId: text(identity["sessionId"]),
    },
    clientId: "private-user",
    submissionId: "read",
  };
  const openedJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
  journal = openedJournal;
  const before = await openedJournal.readSubmission(scope);
  const sequence = await openedJournal.lastSequence();
  const readReceipt = before?.effects.find((effect) => effect.effectId === "read-once");
  if (!readReceipt || readReceipt.outcome !== "completed" || readReceipt.resultSequence === null)
    throw new Error("read fixture did not record a completed matching effect");
  const available = await readOriginal("read", "read-once");
  const retainedStore = createOriginalStore({
    directory: join(stateDirectory, "originals"),
    scope,
    journal: openedJournal,
  });
  const captured = object(await retainedStore.read(readReceipt));
  const originalsDirectory = join(stateDirectory, "originals");
  const originalFilename = text(
    readdirSync(originalsDirectory).find(
      (name) =>
        name.endsWith(".json") &&
        object(JSON.parse(readFileSync(join(originalsDirectory, name), "utf8")))["effectId"] ===
          "read-once",
    ),
  );
  const originalPath = join(originalsDirectory, originalFilename);
  return {
    temporary,
    stateDirectory,
    workspaceDirectory,
    upstreamText,
    producerPath,
    providerRequests: () => providerRequests,
    connect,
    user,
    control,
    rangeConnection,
    readOriginal,
    readOriginalRange,
    readOriginalRangeDuringBarrier,
    execution,
    scope,
    openedJournal,
    before,
    sequence,
    readReceipt,
    available,
    retainedStore,
    captured,
    originalsDirectory,
    originalPath,
    originalBytes: readFileSync(originalPath),
  };
}

it("private user retrieves captured file reads without reopening the producer", async () => {
  const h = await retainedRead();
  const { stateDirectory, upstreamText, producerPath, available, captured, before } = h;
  const { readOriginal, readOriginalRange, readReceipt, retainedStore } = h;
  expect(available).toMatchObject({
    status: "available",
    truncated: true,
    reference: { submissionId: "read", effectId: "read-once" },
  });
  expect(object(captured["result"])).toMatchObject({ operation: "read", text: upstreamText });
  // The read was authorized by the confirmed persistent consent, not the configured grant.
  expect(object(available["origin"])["grantId"]).toMatch(/^consent:sha256:[0-9a-f]{64}$/u);
  const rangeReceipt = before?.effects.find((effect) => effect.effectId === "range-once");
  expect(rangeReceipt).toMatchObject({ outcome: "completed" });
  const ranged = await readOriginal("read", "range-once");
  expect(ranged).toMatchObject({ status: "available", truncated: false });
  expect(object(object(JSON.parse(text(ranged["text"])))["result"])).toMatchObject({
    operation: "read-range",
    offset: 3,
    requestedBytes: 8,
    bytesRead: 8,
    text: "retained",
  });
  const storedBytes = Buffer.from(JSON.stringify(await retainedStore.read(readReceipt)));
  expect(available).toMatchObject({ truncated: true, totalBytes: storedBytes.length });
  expect(Buffer.byteLength(text(available["text"]))).toBeLessThanOrEqual(8192);
  expect(text(available["text"])).toBe(
    storedBytes.subarray(0, Buffer.byteLength(text(available["text"]))).toString("utf8"),
  );
  const producerOpens = readBarrier.producerOpens;
  writeFileSync(producerPath, "changed");
  unlinkSync(producerPath);
  expect(await readOriginal("read", "read-once")).toEqual(available);
  expect(await readOriginal("read", "range-once")).toEqual(ranged);
  const rangedBytes = Buffer.from(text(ranged["text"]));
  const rangeFirst = await readOriginalRange("read", "range-once", 0, 16);
  const rangeSecond = await readOriginalRange("read", "range-once", 16, 8192);
  expect(rangeFirst).toMatchObject({ status: "available", final: false });
  expect(rangeSecond).toMatchObject({ status: "available", final: true });
  expect(
    Buffer.concat([
      Buffer.from(text(rangeFirst["base64"]), "base64"),
      Buffer.from(text(rangeSecond["base64"]), "base64"),
    ]),
  ).toEqual(rangedBytes);
  const first = await readOriginalRange("read", "read-once", 0, 8192);
  const second = await readOriginalRange("read", "read-once", 8192, 8192);
  expect(first).toMatchObject({ status: "available", format: "stored-json", final: false });
  expect(second).toMatchObject({ status: "available", format: "stored-json", final: true });
  expect(
    Buffer.concat([
      Buffer.from(text(first["base64"]), "base64"),
      Buffer.from(text(second["base64"]), "base64"),
    ]),
  ).toEqual(storedBytes);
  expect(readBarrier.producerOpens).toBe(producerOpens);
  // Each retained original has one lifetime sidecar for retention and pinning.
  expect(readdirSync(join(stateDirectory, "originals")).toSorted()).toEqual(
    readdirSync(join(stateDirectory, "originals"))
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => [name, `${name}.lifetime`])
      .toSorted(),
  );
  expect(
    readdirSync(join(stateDirectory, "originals")).filter((name) => name.endsWith(".json")),
  ).toHaveLength(2);
  expect(h.providerRequests()).toBe(3);
});

it("private user alone reads originals, by exact reference and range, without journal writes", async () => {
  const h = await retainedRead();
  const { user, connect, openedJournal, scope, before, sequence, readOriginal } = h;
  for (const principal of ["model", "plugin"] as const) {
    expect(
      await rpc(await connect(principal), "client.session.original.get", {
        submissionId: "read",
        effectId: "read-once",
      }),
    ).toMatchObject({ error: { code: -32001 } });
    expect(
      await rpc(await connect(principal), "client.session.original.range.get", {
        submissionId: "read",
        effectId: "read-once",
        offset: 0,
        length: 1,
      }),
    ).toMatchObject({ error: { code: -32001 } });
  }
  for (const extra of ["runtimeId", "historyId", "clientId", "execution", "profileId", "grantId"]) {
    expect(
      await rpc(user, "client.session.original.get", {
        submissionId: "read",
        effectId: "read-once",
        [extra]: "untrusted",
      }),
    ).toMatchObject({ error: { code: -32602 } });
  }
  for (const [offset, length] of [
    [-1, 1],
    [0, -1],
    [0, 0],
    [0, 8193],
    [0.5, 1],
    [0, 1.5],
    [Number.MAX_SAFE_INTEGER, 8192],
  ]) {
    expect(
      await rpc(user, "client.session.original.range.get", {
        submissionId: "read",
        effectId: "read-once",
        offset,
        length,
      }),
    ).toMatchObject({ error: { code: -32602 } });
  }
  expect(
    await rpc(user, "client.session.original.range.get", {
      submissionId: "read",
      effectId: "read-once",
      offset: 0,
      length: 1,
      profileId: "untrusted",
    }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(await readOriginal("missing", "read-once")).toEqual({ status: "unavailable" });
  expect(await readOriginal("read", "wrong-effect")).toEqual({ status: "unavailable" });
  expect(await openedJournal.lastSequence()).toBe(sequence);
  expect(await openedJournal.readSubmission(scope)).toEqual(before);
});

it("private user gets no original for a receipt that does not match what was stored", async () => {
  const h = await retainedRead();
  const { temporary, openedJournal, scope, originalsDirectory, originalPath } = h;
  const { readOriginal, available, captured } = h;
  const capturedResult = object(captured["result"]);
  const synthetic = async (
    id: string,
    operation: ControlObject,
    storedOperation = operation,
    completed = true,
    storedResult = capturedResult,
  ) => {
    const fixtureScope = { ...scope, submissionId: id };
    await openedJournal.admit({ scope: fixtureScope, payload: { text: "retained fixture" } });
    const intent = await openedJournal.recordIntent(fixtureScope, "fixture", operation);
    if (!intent.effect) throw new Error("missing fixture effect");
    await createOriginalStore({
      directory: originalsDirectory,
      scope: fixtureScope,
      journal: openedJournal,
    }).capture(intent.effect, { operation: storedOperation, result: storedResult });
    if (completed) await openedJournal.recordResult(fixtureScope, "fixture", "completed");
  };
  // The captured consent id is bound to effect "read-once"; under another effect only a configured
  // grant id applies, so without it every case below would be refused for that reason alone.
  const operation: ControlObject = { ...object(captured["operation"]), grantId: "read" };
  const forSubmission = (id: string) => ({ ...operation, journalSubmissionId: id });
  await synthetic("matching", forSubmission("matching"));
  expect(await readOriginal("matching", "fixture")).toMatchObject({ status: "available" });
  await synthetic("unfinished", forSubmission("unfinished"), forSubmission("unfinished"), false);
  expect(await readOriginal("unfinished", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("tampered", forSubmission("tampered"), {
    ...forSubmission("tampered"),
    path: "other.txt",
  });
  const tamperedScope = { ...scope, submissionId: "tampered" };
  const tamperedReceipt = await openedJournal.readSubmission(tamperedScope);
  const tamperedSequence = await openedJournal.lastSequence();
  const tamperedOriginals = readdirSync(originalsDirectory)
    .toSorted()
    .map((name) => readFileSync(join(originalsDirectory, name)));
  const tamperedProviderRequests = h.providerRequests();
  expect(await readOriginal("tampered", "fixture")).toEqual({ status: "unavailable" });
  expect(await openedJournal.readSubmission(tamperedScope)).toEqual(tamperedReceipt);
  expect(await openedJournal.lastSequence()).toBe(tamperedSequence);
  expect(
    readdirSync(originalsDirectory)
      .toSorted()
      .map((name) => readFileSync(join(originalsDirectory, name))),
  ).toEqual(tamperedOriginals);
  expect(h.providerRequests()).toBe(tamperedProviderRequests);
  await synthetic("absent", { ...forSubmission("absent"), grantId: "absent" });
  expect(await readOriginal("absent", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-grant", { ...forSubmission("wrong-grant"), grantId: "edit-only" });
  expect(await readOriginal("wrong-grant", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("bad-result", forSubmission("bad-result"), forSubmission("bad-result"), true, {
    ...capturedResult,
    revision: "sha256:" + "0".repeat(64),
  });
  expect(await readOriginal("bad-result", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-scope", {
    ...forSubmission("wrong-scope"),
    journalSessionId: "different-session",
  });
  expect(await readOriginal("wrong-scope", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-root", { ...forSubmission("wrong-root"), workspaceRoot: temporary });
  expect(await readOriginal("wrong-root", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-profile", {
    ...forSubmission("wrong-profile"),
    profileId: "other-profile",
  });
  expect(await readOriginal("wrong-profile", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-path", {
    ...forSubmission("wrong-path"),
    resourcePath: join(temporary, "notes.txt"),
  });
  expect(await readOriginal("wrong-path", "fixture")).toEqual({ status: "unavailable" });
  const validOriginal = readFileSync(originalPath);
  const damaged = {
    ...object(JSON.parse(validOriginal.toString("utf8"))),
    resultDigest: "sha256:" + "0".repeat(64),
  };
  writeFileSync(originalPath, JSON.stringify(damaged));
  expect(await readOriginal("read", "read-once")).toEqual({ status: "unavailable" });
  writeFileSync(originalPath, validOriginal);
  expect(await readOriginal("read", "read-once")).toEqual(available);
});

it("private user finds no original for a read whose publication failed, without repeating it", async () => {
  const h = await retainedRead();
  const { workspaceDirectory, producerPath, originalsDirectory, openedJournal } = h;
  const { scope, execution, readOriginal, control } = h;
  // A failed publication must leave the receipt unfinished, without repeating a completed sibling.
  writeFileSync(producerPath, "fresh capture");
  const failureScope = { ...scope, submissionId: "capture-failure" };
  await openedJournal.admit({ scope: failureScope, payload: { text: "capture failure" } });
  const goodStore = createOriginalStore({
    directory: originalsDirectory,
    scope: failureScope,
    journal: openedJournal,
  });
  const tools = await createManagedFileTools({
    root: workspaceDirectory,
    execution: {
      profileId: text(execution["profileId"]),
      runId: "failure-run",
      generation: "failure-generation",
      configRevision: "failure-config",
    },
    scope: failureScope,
    policy: { grants: [{ id: "read", directory: ".", operations: ["read"] }] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
    journal: openedJournal,
    originalStore: {
      ...goodStore,
      capture: async (effect, value) => {
        if (effect.effectId === "failed") throw new Error("publication unavailable");
        await goodStore.capture(effect, value);
      },
    },
  });
  expect(await tools.read({ callId: "sibling", path: "notes.txt" })).toMatchObject({
    status: "completed",
  });
  expect(
    await tools.workspaceSearch({
      callId: "workspace",
      query: "fresh",
      excludes: [],
      maxFiles: 10,
      maxBytes: 1024,
      maxResults: 10,
    }),
  ).toMatchObject({
    status: "completed",
    matches: [{ path: "notes.txt", offset: 0 }],
  });
  const opensBeforeWorkspaceRetrieval = readBarrier.producerOpens;
  const workspaceOriginal = await readOriginal("capture-failure", "workspace");
  expect(workspaceOriginal).toMatchObject({ status: "available" });
  expect(object(object(JSON.parse(text(workspaceOriginal["text"])))["result"])).toMatchObject({
    operation: "workspace-search",
    matches: [{ path: "notes.txt", offset: 0 }],
  });
  const workspaceSource = (await openedJournal.readSubmission(failureScope))?.effects.find(
    (effect) => effect.effectId.startsWith("workspace:file:"),
  );
  if (!workspaceSource) throw new Error("workspace source receipt missing");
  expect(await readOriginal("capture-failure", workspaceSource.effectId)).toMatchObject({
    status: "available",
  });
  expect(readBarrier.producerOpens).toBe(opensBeforeWorkspaceRetrieval);
  const siblingBefore = (await openedJournal.readSubmission(failureScope))?.effects.find(
    (effect) => effect.effectId === "sibling",
  );
  expect(await tools.read({ callId: "failed", path: "notes.txt" })).toEqual({
    status: "reconcile",
    reason: "result-unavailable",
  });
  const failedReceipt = (await openedJournal.readSubmission(failureScope))?.effects.find(
    (effect) => effect.effectId === "failed",
  );
  expect(failedReceipt).toMatchObject({ outcome: null, resultSequence: null });
  expect(await readOriginal("capture-failure", "failed")).toEqual({ status: "unavailable" });
  const opensBeforeRepeat = readBarrier.producerOpens;
  expect(await tools.read({ callId: "sibling", path: "notes.txt" })).toMatchObject({
    status: "reconcile",
    reason: "prior-effect",
  });
  expect(await tools.read({ callId: "failed", path: "notes.txt" })).toMatchObject({
    status: "reconcile",
  });
  expect(readBarrier.producerOpens).toBe(opensBeforeRepeat);
  expect(
    (await openedJournal.readSubmission(failureScope))?.effects.find(
      (effect) => effect.effectId === "sibling",
    ),
  ).toEqual(siblingBefore);
  const noStoreScope = { ...scope, submissionId: "without-store" };
  await openedJournal.admit({ scope: noStoreScope, payload: { text: "read without retention" } });
  const noStoreTools = await createManagedFileTools({
    root: workspaceDirectory,
    execution: {
      profileId: text(execution["profileId"]),
      runId: "no-store-run",
      generation: "no-store-generation",
      configRevision: "no-store-config",
    },
    scope: noStoreScope,
    policy: { grants: [{ id: "read", directory: ".", operations: ["read"] }] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
    journal: openedJournal,
  });
  expect(await noStoreTools.read({ callId: "unretained", path: "notes.txt" })).toMatchObject({
    status: "completed",
    operation: "read",
    text: "fresh capture",
  });
  expect(await readOriginal("without-store", "unretained")).toEqual({ status: "unavailable" });
  await result(control, "client.file.grant.revoke", { grantId: "read" });
  expect(await readOriginal("capture-failure", "workspace")).toEqual({ status: "unavailable" });
});

it("private user reads originals only for its window's session and only while the grant holds", async () => {
  const h = await retainedRead();
  const { user, control, rangeConnection, execution, originalPath, originalBytes } = h;
  const { readOriginal, readOriginalRange, readOriginalRangeDuringBarrier } = h;
  const { openedJournal, scope, before, producerPath } = h;
  const requestCount = h.providerRequests();
  let releaseRead: (() => void) | undefined;
  cleanups.push(() => releaseRead?.());
  unlinkSync(producerPath);
  const created = await result(user, "client.profile.create", { displayName: "Other session" });
  const otherId = text(object(object(created["result"])["profile"])["id"]);
  let enterBothSessionReads!: () => void;
  const bothSessionReadsStarted = new Promise<void>((resolve) => {
    enterBothSessionReads = resolve;
  });
  let sessionReadEntries = 0;
  readBarrier.path = originalPath;
  readBarrier.remaining = 2;
  readBarrier.entered = () => {
    sessionReadEntries++;
    if (sessionReadEntries === 2) enterBothSessionReads();
  };
  readBarrier.gate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const switchedRead = readOriginal("read", "read-once");
  const switchedRangeRead = readOriginalRangeDuringBarrier("read", "read-once", 0, 16);
  await bothSessionReadsStarted;
  if (!releaseRead) throw new Error("read barrier release was unavailable");
  releaseRead();
  expect(await switchedRead).toMatchObject({ status: "available" });
  expect(await switchedRangeRead).toMatchObject({ status: "available" });
  // Each window's own selection decides which session's originals it can read.
  await result(user, "client.profile.select", { profileId: otherId });
  await result(rangeConnection, "client.profile.select", { profileId: otherId });
  expect(await readOriginal("read", "read-once")).toEqual({ status: "unavailable" });
  expect(await readOriginalRangeDuringBarrier("read", "read-once", 0, 16)).toEqual({
    status: "unavailable",
  });
  await result(user, "client.profile.select", { profileId: text(execution["profileId"]) });
  await result(rangeConnection, "client.profile.select", {
    profileId: text(execution["profileId"]),
  });
  expect(await readOriginal("read", "read-once")).toMatchObject({ status: "available" });
  expect(await openedJournal.readSubmission(scope)).toEqual(before);
  expect(readFileSync(originalPath)).toEqual(originalBytes);
  unlinkSync(originalPath);
  expect(await readOriginal("read", "read-once")).toEqual({ status: "unavailable" });
  writeFileSync(originalPath, originalBytes, { mode: 0o600 });
  expect(await readOriginal("read", "read-once")).toMatchObject({ status: "available" });
  const beforeRetrieval = await openedJournal.lastSequence();
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  expect(await readOriginalRange("read", "read-once", 0, 16)).toMatchObject({
    status: "available",
    offset: 0,
    byteLength: 16,
    partial: true,
    final: false,
  });
  readBarrier.path = originalPath;
  readBarrier.remaining = 2;
  let revokedReadEntries = 0;
  readBarrier.entered = () => {
    revokedReadEntries++;
    if (revokedReadEntries === 2) entered();
  };
  readBarrier.gate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const pending = readOriginal("read", "read-once");
  const pendingRange = readOriginalRangeDuringBarrier("read", "read-once", 16, 16);
  await started;
  await result(control, "client.file.grant.revoke", { grantId: "read" });
  if (!releaseRead) throw new Error("read barrier release was unavailable");
  releaseRead();
  expect(await pending).toEqual({ status: "unavailable" });
  expect(await pendingRange).toEqual({ status: "unavailable" });
  expect(await readOriginal("read", "read-once")).toEqual({ status: "unavailable" });
  expect(await readOriginalRange("read", "read-once", 16, 16)).toEqual({
    status: "unavailable",
  });
  expect(await openedJournal.lastSequence()).toBe(beforeRetrieval);
  expect(h.providerRequests()).toBe(requestCount);
  expect(readFileSync(originalPath)).toEqual(originalBytes);
});
