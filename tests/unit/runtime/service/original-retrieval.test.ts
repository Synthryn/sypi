import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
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
import { expect, it, onTestFinished, vi } from "vitest";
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
} from "../../../../packages/protocol/src/session-contract.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const readBarrier = vi.hoisted(() => ({
  path: "",
  remaining: 0,
  entered: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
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

function object(value: unknown): ControlObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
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

async function startSearchRuntime() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-original-read-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, "notes.txt"), "é retained é");
  onTestFinished(() => rmSync(temporary, { recursive: true, force: true }));
  const provider = { requests: 0 };
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [{ id: "read", directory: ".", operations: ["read"] }],
    provider: {
      kind: "responses",
      label: "Offline search",
      credentialReference: "offline-credential",
      modelReference: "offline-model",
      selection: { accountId: "offline", apiKey: "synthetic-key", model: "offline" },
      toolDescriptions: { search: "Search the permitted file." },
      fetcher: async () => {
        provider.requests++;
        const id = `offline-${provider.requests}`;
        const itemId = `${id}-item`;
        let item: ControlObject;
        let body: string;
        if (provider.requests === 1) {
          const args = JSON.stringify({
            path: "notes.txt",
            query: "é",
            range: { offset: 0, length: 100 },
            maxResults: 10,
          });
          item = {
            id: itemId,
            type: "function_call",
            call_id: "search-once",
            name: "search",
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
            content: [{ type: "output_text", text: "Search complete." }],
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
              delta: "Search complete.",
            }) +
            event("response.output_text.done", {
              response_id: id,
              output_index: 0,
              content_index: 0,
              item_id: itemId,
              text: "Search complete.",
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
  onTestFinished(async () => {
    await application.waitForActiveDispatches();
    await application.close();
  });
  const connect = async (principal: "user" | "model" | "plugin") => {
    const connection = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    onTestFinished(() => connection.close());
    return connection;
  };
  return { temporary, stateDirectory, workspaceDirectory, provider, connect };
}

/** A runtime whose one turn ran a file search, so an original is retained for `search-once`. */
async function startSearched() {
  const runtime = await startSearchRuntime();
  const { stateDirectory, workspaceDirectory, provider, connect } = runtime;
  onTestFinished(() => {
    readBarrier.path = "";
    readBarrier.remaining = 0;
    readBarrier.entered = undefined;
    readBarrier.gate = undefined;
  });
  const user = await connect("user");
  const control = await connect("user");
  const rangeConnection = await connect("user");
  const peer = createRemoteProfilePeer(user);
  const rangePeer = createRemoteProfilePeer(rangeConnection);
  const opened = await result(user, "client.runtime.open", {});
  const projection = object(parseControlFrame(Buffer.from(text(opened["frame"]))).value);
  const identity = object(projection["identity"]);
  const recent = projection["recent"];
  if (!Array.isArray(recent)) throw new Error("missing ready execution");
  const execution = object(object(object(recent.at(-1))["event"])["execution"]);
  const profileId = text(execution["profileId"]);
  await confirmReadConsent(stateDirectory, workspaceDirectory, profileId);
  const terminal = new Promise<ControlObject>((resolve) => {
    const detach = user.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
        return;
      detach();
      resolve(object(envelope.params));
    });
  });
  expect(
    await result(user, "client.session.submit", {
      sequenceId: "search",
      payload: { text: "Search the file once." },
      selectionRevision: opened["selectionRevision"],
    }),
  ).toMatchObject({ status: "admitted" });
  expect(await terminal).toMatchObject({ submissionId: "search", status: "completed", identity });
  expect(provider.requests).toBe(2);
  const scope: JournalScope = {
    identity: {
      runtimeId: text(identity["runtimeId"]),
      historyId: text(identity["historyId"]),
      sessionId: text(identity["sessionId"]),
    },
    clientId: "private-user",
    submissionId: "search",
  };
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  onTestFinished(() => journal.close());
  if (!peer.getSessionOriginal) throw new Error("missing retained-original client capability");
  if (!peer.getSessionOriginalRange || !rangePeer.getSessionOriginalRange)
    throw new Error("missing retained-original range client capability");
  const originalsDirectory = join(stateDirectory, "originals");
  const payloads = readdirSync(originalsDirectory).filter((name) => name.endsWith(".json"));
  expect(payloads).toHaveLength(1);
  const originalPath = join(originalsDirectory, text(payloads[0]));
  return {
    ...runtime,
    user,
    control,
    rangeConnection,
    profileId,
    scope,
    journal,
    originalsDirectory,
    originalPath,
    originalBytes: readFileSync(originalPath),
    readOriginal: peer.getSessionOriginal.bind(peer),
    readOriginalRange: peer.getSessionOriginalRange.bind(peer),
    readOriginalRangeDuringBarrier: rangePeer.getSessionOriginalRange.bind(rangePeer),
  };
}

/** The stored operation and result behind the retained search. */
async function capturedSearch(
  readOriginal: Awaited<ReturnType<typeof startSearched>>["readOriginal"],
) {
  return object(JSON.parse(text((await readOriginal("search", "search-once"))["text"])));
}

/** Holds the next two reads of `path` until `during` has finished, then settles both. */
async function holdTwoReads(
  path: string,
  reads: () => Promise<ControlObject>[],
  during: () => Promise<unknown>,
) {
  let release!: () => void;
  let enterBoth!: () => void;
  const bothEntered = new Promise<void>((resolve) => {
    enterBoth = resolve;
  });
  let entries = 0;
  readBarrier.path = path;
  readBarrier.remaining = 2;
  readBarrier.entered = () => {
    entries++;
    if (entries === 2) enterBoth();
  };
  readBarrier.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = reads();
  try {
    await bothEntered;
    await during();
  } finally {
    release();
    readBarrier.entered = undefined;
    readBarrier.gate = undefined;
  }
  return Promise.all(held);
}

it("private user reads a retained search original and its byte ranges", async () => {
  const { journal, scope, readOriginal, readOriginalRange } = await startSearched();
  const receipt = (await journal.readSubmission(scope))?.effects.find(
    (effect) => effect.effectId === "search-once",
  );
  expect(receipt).toMatchObject({ outcome: "completed", resultSequence: expect.anything() });
  const available = await readOriginal("search", "search-once");
  expect(available).toMatchObject({
    status: "available",
    truncated: false,
    reference: { submissionId: "search", effectId: "search-once" },
  });
  const captured = object(JSON.parse(text(available["text"])));
  expect(object(captured["result"])["matches"]).toEqual([0, 12]);
  const grantId = text(object(captured["operation"])["grantId"]);
  expect(grantId).toMatch(/^consent:/u);
  expect(object(available["origin"])["grantId"]).toBe(grantId);
  const smallBytes = Buffer.from(JSON.stringify(captured), "utf8");
  const smallRange = await readOriginalRange("search", "search-once", 0, 8192);
  expect(smallRange).toMatchObject({
    status: "available",
    format: "stored-json",
    encoding: "base64",
    offset: 0,
    byteLength: smallBytes.length,
    totalBytes: smallBytes.length,
    partial: false,
    final: true,
    reference: { submissionId: "search", effectId: "search-once" },
  });
  expect(Buffer.from(text(smallRange["base64"]), "base64")).toEqual(smallBytes);
  expect(object(smallRange["origin"])["grantId"]).toBe(grantId);
  expect(await readOriginalRange("search", "search-once", smallBytes.length, 1)).toMatchObject({
    status: "available",
    offset: smallBytes.length,
    byteLength: 0,
    totalBytes: smallBytes.length,
    partial: true,
    final: true,
    base64: "",
  });
  expect(
    await readOriginalRange("search", "search-once", smallBytes.length - 2, 8192),
  ).toMatchObject({
    status: "available",
    offset: smallBytes.length - 2,
    byteLength: 2,
    totalBytes: smallBytes.length,
    partial: true,
    final: true,
  });
  expect(await readOriginalRange("search", "search-once", smallBytes.length + 1, 1)).toEqual({
    status: "unavailable",
  });
});

it("a retained original is refused to other principals, forged scope and invalid ranges", async () => {
  const { journal, scope, connect, user, readOriginal } = await startSearched();
  const before = await journal.readSubmission(scope);
  const sequence = await journal.lastSequence();
  for (const principal of ["model", "plugin"] as const) {
    expect(
      await rpc(await connect(principal), "client.session.original.get", {
        submissionId: "search",
        effectId: "search-once",
      }),
    ).toMatchObject({ error: { code: -32001 } });
    expect(
      await rpc(await connect(principal), "client.session.original.range.get", {
        submissionId: "search",
        effectId: "search-once",
        offset: 0,
        length: 1,
      }),
    ).toMatchObject({ error: { code: -32001 } });
  }
  for (const extra of ["runtimeId", "historyId", "clientId", "execution", "profileId", "grantId"]) {
    expect(
      await rpc(user, "client.session.original.get", {
        submissionId: "search",
        effectId: "search-once",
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
        submissionId: "search",
        effectId: "search-once",
        offset,
        length,
      }),
    ).toMatchObject({ error: { code: -32602 } });
  }
  expect(
    await rpc(user, "client.session.original.range.get", {
      submissionId: "search",
      effectId: "search-once",
      offset: 0,
      length: 1,
      profileId: "untrusted",
    }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(await readOriginal("missing", "search-once")).toEqual({ status: "unavailable" });
  expect(await readOriginal("search", "wrong-effect")).toEqual({ status: "unavailable" });
  expect(await journal.lastSequence()).toBe(sequence);
  expect(await journal.readSubmission(scope)).toEqual(before);
});

it("a retained original that does not match its receipt is unavailable", async () => {
  const {
    temporary,
    provider,
    journal: openedJournal,
    scope,
    originalsDirectory,
    readOriginal,
  } = await startSearched();
  const captured = await capturedSearch(readOriginal);
  const capturedResult = object(captured["result"]);
  const synthetic = async (
    id: string,
    operation: ControlObject,
    storedOperation = operation,
    completed = true,
  ) => {
    const fixtureScope = { ...scope, submissionId: id };
    await openedJournal.admit({ scope: fixtureScope, payload: { text: "retained fixture" } });
    const intent = await openedJournal.recordIntent(fixtureScope, "fixture", operation);
    if (!intent.effect) throw new Error("missing fixture effect");
    await createOriginalStore({
      directory: originalsDirectory,
      scope: fixtureScope,
      journal: openedJournal,
    }).capture(intent.effect, { operation: storedOperation, result: capturedResult });
    if (completed) await openedJournal.recordResult(fixtureScope, "fixture", "completed");
  };
  const operation = object(captured["operation"]);
  // Synthetic payload/range fixtures use supported legacy receipts, not another call's consent.
  const forSubmission = (id: string) => ({
    ...operation,
    grantId: "read",
    journalSubmissionId: id,
  });
  await synthetic("unfinished", forSubmission("unfinished"), forSubmission("unfinished"), false);
  expect(await readOriginal("unfinished", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("tampered", forSubmission("tampered"), {
    ...forSubmission("tampered"),
    maxResults: 9,
  });
  const tamperedScope = { ...scope, submissionId: "tampered" };
  const tamperedReceipt = await openedJournal.readSubmission(tamperedScope);
  const tamperedSequence = await openedJournal.lastSequence();
  const tamperedOriginals = readdirSync(originalsDirectory)
    .toSorted()
    .map((name) => readFileSync(join(originalsDirectory, name)));
  const tamperedProviderRequests = provider.requests;
  expect(await readOriginal("tampered", "fixture")).toEqual({ status: "unavailable" });
  expect(await openedJournal.readSubmission(tamperedScope)).toEqual(tamperedReceipt);
  expect(await openedJournal.lastSequence()).toBe(tamperedSequence);
  expect(
    readdirSync(originalsDirectory)
      .toSorted()
      .map((name) => readFileSync(join(originalsDirectory, name))),
  ).toEqual(tamperedOriginals);
  expect(provider.requests).toBe(tamperedProviderRequests);
  await synthetic("absent", { ...forSubmission("absent"), grantId: "absent" });
  expect(await readOriginal("absent", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-scope", {
    ...forSubmission("wrong-scope"),
    journalSessionId: "different-session",
  });
  expect(await readOriginal("wrong-scope", "fixture")).toEqual({ status: "unavailable" });
  await synthetic("wrong-root", { ...forSubmission("wrong-root"), workspaceRoot: temporary });
  expect(await readOriginal("wrong-root", "fixture")).toEqual({ status: "unavailable" });
});

it("a large retained original is cut on a character boundary and read whole in ranges", async () => {
  const {
    journal: openedJournal,
    scope,
    originalsDirectory,
    readOriginal,
    readOriginalRange,
  } = await startSearched();
  const captured = await capturedSearch(readOriginal);
  const operation = object(captured["operation"]);
  const forSubmission = (id: string) => ({
    ...operation,
    grantId: "read",
    journalSubmissionId: id,
  });
  const largeScope = { ...scope, submissionId: "large" };
  const largeOperation = {
    ...forSubmission("large"),
    query: "é",
    offset: 100000,
    length: 60000,
    maxResults: 1000,
  };
  const largeResult = {
    status: "completed",
    operation: "search",
    offset: 100000,
    requestedBytes: 60000,
    bytesRead: 60000,
    matches: Array.from({ length: 1000 }, (_, index) => 100000 + index),
    truncated: false,
  };
  const seedJson = parseControlFrame(
    Buffer.from(`${JSON.stringify({ operation: largeOperation, result: largeResult })}\n`),
  ).logicalIdentity;
  const queryStart = Buffer.from(seedJson).indexOf(Buffer.from("é"));
  const paddingBytes = 8191 - queryStart;
  expect(queryStart).toBeGreaterThan(0);
  expect(paddingBytes).toBeGreaterThan(0);
  // Newlines expand in JSON, allowing a valid bounded query to cross the projection boundary.
  largeOperation.query =
    "\n".repeat(Math.floor(paddingBytes / 2)) + "x".repeat(paddingBytes % 2) + "é".repeat(100);
  expect(Buffer.byteLength(largeOperation.query)).toBeLessThanOrEqual(4096);
  await openedJournal.admit({ scope: largeScope, payload: { text: "large retained fixture" } });
  const largeIntent = await openedJournal.recordIntent(largeScope, "large", largeOperation);
  if (!largeIntent.effect) throw new Error("missing large effect");
  const largeStore = createOriginalStore({
    directory: originalsDirectory,
    scope: largeScope,
    journal: openedJournal,
  });
  await largeStore.capture(largeIntent.effect, {
    operation: largeOperation,
    result: largeResult,
  });
  await openedJournal.recordResult(largeScope, "large", "completed");
  const largeReceipt = (await openedJournal.readSubmission(largeScope))?.effects.find(
    (effect) => effect.effectId === "large",
  );
  if (!largeReceipt) throw new Error("missing completed large effect");
  const storedLarge = await largeStore.read(largeReceipt);
  if (storedLarge === undefined) throw new Error("missing large original");
  const storedBytes = Buffer.from(JSON.stringify(storedLarge));
  expect(storedBytes[8191]).toBe(0xc3);
  expect(storedBytes[8192]).toBe(0xa9);
  const expectedPrefix = new TextDecoder("utf-8", { fatal: true }).decode(
    storedBytes.subarray(0, 8191),
  );
  const largeSequence = await openedJournal.lastSequence();
  const large = await readOriginal("large", "large");
  expect(await openedJournal.lastSequence()).toBe(largeSequence);
  expect(large).toMatchObject({
    status: "available",
    truncated: true,
    totalBytes: storedBytes.length,
    text: expectedPrefix,
  });
  expect(Buffer.byteLength(text(large["text"]))).toBe(8191);
  const largeRangeFirst = await readOriginalRange("large", "large", 0, 8192);
  const largeRangeSecond = await readOriginalRange("large", "large", 8192, 8192);
  expect(largeRangeFirst).toMatchObject({
    status: "available",
    offset: 0,
    byteLength: 8192,
    totalBytes: storedBytes.length,
    partial: true,
    final: false,
  });
  expect(largeRangeSecond).toMatchObject({
    status: "available",
    offset: 8192,
    byteLength: storedBytes.length - 8192,
    totalBytes: storedBytes.length,
    partial: true,
    final: true,
  });
  expect(
    Buffer.concat([
      Buffer.from(text(largeRangeFirst["base64"]), "base64"),
      Buffer.from(text(largeRangeSecond["base64"]), "base64"),
    ]),
  ).toEqual(storedBytes);
  expect(Buffer.from(text(largeRangeFirst["base64"]), "base64").at(-1)).toBe(0xc3);
  expect(Buffer.from(text(largeRangeSecond["base64"]), "base64")[0]).toBe(0xa9);
  expect(await openedJournal.lastSequence()).toBe(largeSequence);
});

it("a retained original follows the window's selected profile and its stored file", async () => {
  const {
    journal,
    scope,
    user,
    rangeConnection,
    profileId,
    originalPath,
    originalBytes,
    readOriginal,
    readOriginalRangeDuringBarrier,
  } = await startSearched();
  const before = await journal.readSubmission(scope);
  const created = await result(user, "client.profile.create", { displayName: "Other session" });
  const otherId = text(object(object(created["result"])["profile"])["id"]);
  const heldReads = () => [
    readOriginal("search", "search-once"),
    readOriginalRangeDuringBarrier("search", "search-once", 0, 16),
  ];
  expect(await holdTwoReads(originalPath, heldReads, async () => {})).toEqual([
    expect.objectContaining({ status: "available" }),
    expect.objectContaining({ status: "available" }),
  ]);
  // Each window's own selection decides which session's originals it can read.
  await result(user, "client.profile.select", { profileId: otherId });
  await result(rangeConnection, "client.profile.select", { profileId: otherId });
  expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
  expect(await readOriginalRangeDuringBarrier("search", "search-once", 0, 16)).toEqual({
    status: "unavailable",
  });
  await result(user, "client.profile.select", { profileId: profileId });
  await result(rangeConnection, "client.profile.select", {
    profileId: profileId,
  });
  expect(await readOriginal("search", "search-once")).toMatchObject({ status: "available" });
  expect(await journal.readSubmission(scope)).toEqual(before);
  expect(readFileSync(originalPath)).toEqual(originalBytes);
  unlinkSync(originalPath);
  expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
  writeFileSync(originalPath, originalBytes, { mode: 0o600 });
  expect(await readOriginal("search", "search-once")).toMatchObject({ status: "available" });
});

it("revoking the read grant during held reads leaves the original unavailable", async () => {
  const {
    provider,
    journal,
    control,
    originalPath,
    originalBytes,
    readOriginal,
    readOriginalRange,
    readOriginalRangeDuringBarrier,
  } = await startSearched();
  const requestCount = provider.requests;
  const beforeRetrieval = await journal.lastSequence();
  expect(await readOriginalRange("search", "search-once", 0, 16)).toMatchObject({
    status: "available",
    offset: 0,
    byteLength: 16,
    partial: true,
    final: false,
  });
  expect(
    await holdTwoReads(
      originalPath,
      () => [
        readOriginal("search", "search-once"),
        readOriginalRangeDuringBarrier("search", "search-once", 16, 16),
      ],
      () => result(control, "client.file.grant.revoke", { grantId: "read" }),
    ),
  ).toEqual([{ status: "unavailable" }, { status: "unavailable" }]);
  expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
  expect(await readOriginalRange("search", "search-once", 16, 16)).toEqual({
    status: "unavailable",
  });
  expect(await journal.lastSequence()).toBe(beforeRetrieval);
  expect(provider.requests).toBe(requestCount);
  expect(readFileSync(originalPath)).toEqual(originalBytes);
});

it("the client refuses a malformed retained-original range and an empty one", async () => {
  const validRange = {
    status: "available",
    format: "stored-json",
    encoding: "base64",
    offset: 0,
    byteLength: 1,
    totalBytes: 2,
    partial: true,
    final: false,
    base64: "YQ==",
    reference: { submissionId: "search", effectId: "search-once" },
    origin: { grantId: "read" },
  } satisfies ControlObject;
  for (const { response: malformed, length } of [
    { response: { ...validRange, base64: "YQ" }, length: 1 },
    { response: { ...validRange, byteLength: 2 }, length: 1 },
    { response: validRange, length: 2 },
    { response: { ...validRange, totalBytes: 1_073_741_825 }, length: 1 },
  ]) {
    const malformedConnection: PrivateLocalConnection = {
      sendFrame: async (frame) => {
        const rangeRequest = parseRpcEnvelope(frame);
        if (rangeRequest.kind !== "request") throw new Error("expected range request");
        return encodeRpcResponse(rangeRequest.id, { result: malformed });
      },
      onFrame: () => () => {},
      close: async () => {},
    };
    const malformedPeer = createRemoteProfilePeer(malformedConnection);
    if (!malformedPeer.getSessionOriginalRange)
      throw new Error("missing retained-original range capability");
    await expect(
      malformedPeer.getSessionOriginalRange("search", "search-once", 0, length),
    ).rejects.toThrow("invalid retained-original range");
  }
  const invalidRequestPeer = createRemoteProfilePeer({
    sendFrame: async () => {
      throw new Error("invalid request reached the transport");
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  if (!invalidRequestPeer.getSessionOriginalRange)
    throw new Error("missing retained-original range capability");
  await expect(
    invalidRequestPeer.getSessionOriginalRange("search", "search-once", 0, 0),
  ).rejects.toThrow("invalid retained-original range");
});

it("a profile delete during a held read leaves moved windows without the deleted profile's original", async () => {
  const {
    provider,
    journal,
    control,
    profileId,
    originalPath,
    readOriginal,
    readOriginalRangeDuringBarrier: readRange,
  } = await startSearched();
  const heldReads = () => [
    readOriginal("search", "search-once"),
    readRange("search", "search-once", 0, 16),
  ];
  const sequence = await journal.lastSequence();
  const requests = provider.requests;
  const created = await result(control, "client.profile.create", { displayName: "Unrelated" });
  const unrelatedId = text(object(object(created["result"])["profile"])["id"]);
  // Deleting a profile no reading window shows leaves held reads intact.
  expect(
    await holdTwoReads(originalPath, heldReads, () =>
      result(control, "client.profile.delete", { profileId: unrelatedId }),
    ),
  ).toEqual([
    expect.objectContaining({ status: "available" }),
    expect.objectContaining({ status: "available" }),
  ]);
  // Deleting the shown profile moves both windows to the fallback mid-read.
  expect(
    await holdTwoReads(originalPath, heldReads, () =>
      result(control, "client.profile.delete", { profileId: profileId }),
    ),
  ).toEqual([{ status: "unavailable" }, { status: "unavailable" }]);
  expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
  expect(await journal.lastSequence()).toBe(sequence);
  expect(provider.requests).toBe(requests);
});
