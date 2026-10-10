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
import { expect, it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { parseControlFrame, type ControlObject } from "../../../protocol/src/session-contract.ts";
import { createOriginalStore } from "../artifacts/originals.ts";
import { openJournal, type JournalScope } from "../storage/journal.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

const readBarrier = vi.hoisted(() => ({
  path: "",
  entered: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[0] === readBarrier.path) {
        readBarrier.path = "";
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

it("private user reads a retained search original under current authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-original-read-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, "notes.txt"), "é retained é");
  let providerRequests = 0;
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
        providerRequests++;
        const id = `offline-${providerRequests}`;
        const itemId = `${id}-item`;
        let item: ControlObject;
        let body: string;
        if (providerRequests === 1) {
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
  const connections: PrivateLocalConnection[] = [];
  const connect = async (principal: "user" | "model" | "plugin") => {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    connections.push(connection);
    return connection;
  };
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  let releaseRead: (() => void) | undefined;
  try {
    const user = await connect("user");
    const control = await connect("user");
    const peer = createRemoteProfilePeer(user);
    if (!peer.getSessionOriginal) throw new Error("missing retained-original client capability");
    const readOriginal = peer.getSessionOriginal.bind(peer);
    const opened = await result(user, "client.runtime.open", {});
    const projection = object(parseControlFrame(Buffer.from(text(opened["frame"]))).value);
    const identity = object(projection["identity"]);
    const recent = projection["recent"];
    if (!Array.isArray(recent)) throw new Error("missing ready execution");
    const execution = object(object(object(recent.at(-1))["event"])["execution"]);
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
          sequenceId: "search",
          payload: { text: "Search the file once." },
          execution,
        }),
      ).toMatchObject({ status: "admitted" });
      expect(await terminal).toMatchObject({
        submissionId: "search",
        status: "completed",
        identity,
      });
      expect(providerRequests).toBe(2);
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
      submissionId: "search",
    };
    const openedJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
    journal = openedJournal;
    const before = await openedJournal.readSubmission(scope);
    const sequence = await openedJournal.lastSequence();
    const searchReceipt = before?.effects.find((effect) => effect.effectId === "search-once");
    if (
      !searchReceipt ||
      searchReceipt.outcome !== "completed" ||
      searchReceipt.resultSequence === null
    )
      throw new Error("search fixture did not record a completed matching effect");
    const available = await readOriginal("search", "search-once");
    expect(available).toMatchObject({
      status: "available",
      truncated: false,
      reference: { submissionId: "search", effectId: "search-once" },
    });
    const captured = object(JSON.parse(text(available["text"])));
    expect(object(captured["result"])["matches"]).toEqual([0, 12]);
    expect(object(available["origin"])["grantId"]).toBe("read");
    expect(readdirSync(join(stateDirectory, "originals"))).toHaveLength(1);
    const requestCount = providerRequests;
    expect(requestCount).toBe(2);
    const originalsDirectory = join(stateDirectory, "originals");
    const originalFilename = text(readdirSync(originalsDirectory)[0]);
    const originalPath = join(originalsDirectory, originalFilename);
    const originalBytes = readFileSync(originalPath);
    for (const principal of ["model", "plugin"] as const) {
      expect(
        await rpc(await connect(principal), "client.session.original.get", {
          submissionId: "search",
          effectId: "search-once",
        }),
      ).toMatchObject({ error: { code: -32001 } });
    }
    for (const extra of [
      "runtimeId",
      "historyId",
      "clientId",
      "execution",
      "profileId",
      "grantId",
    ]) {
      expect(
        await rpc(user, "client.session.original.get", {
          submissionId: "search",
          effectId: "search-once",
          [extra]: "untrusted",
        }),
      ).toMatchObject({ error: { code: -32602 } });
    }
    expect(await readOriginal("missing", "search-once")).toEqual({ status: "unavailable" });
    expect(await readOriginal("search", "wrong-effect")).toEqual({ status: "unavailable" });
    expect(await openedJournal.lastSequence()).toBe(sequence);
    expect(await openedJournal.readSubmission(scope)).toEqual(before);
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
    const forSubmission = (id: string) => ({ ...operation, journalSubmissionId: id });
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
    const tamperedProviderRequests = providerRequests;
    expect(await readOriginal("tampered", "fixture")).toEqual({ status: "unavailable" });
    expect(await openedJournal.readSubmission(tamperedScope)).toEqual(tamperedReceipt);
    expect(await openedJournal.lastSequence()).toBe(tamperedSequence);
    expect(
      readdirSync(originalsDirectory)
        .toSorted()
        .map((name) => readFileSync(join(originalsDirectory, name))),
    ).toEqual(tamperedOriginals);
    expect(providerRequests).toBe(tamperedProviderRequests);
    await synthetic("absent", { ...forSubmission("absent"), grantId: "absent" });
    expect(await readOriginal("absent", "fixture")).toEqual({ status: "unavailable" });
    await synthetic("wrong-scope", {
      ...forSubmission("wrong-scope"),
      journalSessionId: "different-session",
    });
    expect(await readOriginal("wrong-scope", "fixture")).toEqual({ status: "unavailable" });
    await synthetic("wrong-root", { ...forSubmission("wrong-root"), workspaceRoot: temporary });
    expect(await readOriginal("wrong-root", "fixture")).toEqual({ status: "unavailable" });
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
    const created = await result(user, "client.profile.create", { displayName: "Other session" });
    const otherId = text(object(object(created["result"])["profile"])["id"]);
    let sessionEntered!: () => void;
    const sessionStarted = new Promise<void>((resolve) => {
      sessionEntered = resolve;
    });
    readBarrier.path = originalPath;
    readBarrier.entered = sessionEntered;
    readBarrier.gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const switchedRead = readOriginal("search", "search-once");
    await sessionStarted;
    await result(control, "client.profile.select", { profileId: otherId });
    if (!releaseRead) throw new Error("read barrier release was unavailable");
    releaseRead();
    expect(await switchedRead).toEqual({ status: "unavailable" });
    expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
    await result(user, "client.profile.select", { profileId: text(execution["profileId"]) });
    expect(await readOriginal("search", "search-once")).toMatchObject({ status: "available" });
    expect(await openedJournal.readSubmission(scope)).toEqual(before);
    expect(readFileSync(originalPath)).toEqual(originalBytes);
    unlinkSync(originalPath);
    expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
    writeFileSync(originalPath, originalBytes, { mode: 0o600 });
    expect(await readOriginal("search", "search-once")).toMatchObject({ status: "available" });
    const beforeRetrieval = await openedJournal.lastSequence();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    readBarrier.path = originalPath;
    readBarrier.entered = entered;
    readBarrier.gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const pending = readOriginal("search", "search-once");
    await started;
    await result(control, "client.file.grant.revoke", { grantId: "read" });
    if (!releaseRead) throw new Error("read barrier release was unavailable");
    releaseRead();
    expect(await pending).toEqual({ status: "unavailable" });
    expect(await readOriginal("search", "search-once")).toEqual({ status: "unavailable" });
    expect(await openedJournal.lastSequence()).toBe(beforeRetrieval);
    expect(providerRequests).toBe(requestCount);
    expect(readFileSync(originalPath)).toEqual(originalBytes);
  } finally {
    releaseRead?.();
    readBarrier.path = "";
    await journal?.close();
    for (const connection of connections) await connection.close();
    await application.waitForActiveDispatches();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
