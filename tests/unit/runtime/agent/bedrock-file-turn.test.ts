import { createHash } from "node:crypto";
import { setParallelReads } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/conversation.ts";
import {
  openJournal,
  type Journal,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import type { ContributorObservation } from "../../../../packages/runtime/src/usage/contributors.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import {
  LOOP_REQUEST_PREFIX,
  runAdmittedBedrockConverseFileLoop,
} from "../../../../packages/runtime/src/agent/bedrock-file-turn.ts";

// Every MCP call asks for progress under a fresh token.
const anyMeta: unknown = expect.any(Object);

const identity = { runtimeId: "runtime-bedrock", historyId: "history-bedrock" };
const execution: ExecutionIdentity = {
  profileId: "profile-bedrock",
  runId: "run-bedrock",
  generation: "generation-bedrock",
  configRevision: "revision-bedrock",
};
const initialFileText = "Bedrock fixture note\n";
const apiKey = "synthetic-bedrock-file-key";
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
}

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

function result(frame: Uint8Array | undefined): ControlObject {
  if (!frame) throw new Error("client submit omitted its response");
  const envelope = parseRpcEnvelope(frame);
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error("client submit did not return a successful response");
  }
  return object(envelope.result);
}

function encodeSubmit(sequenceId: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", `bedrock-${sequenceId}`, {
    sequenceId,
    payload: { text: "Read the admitted Bedrock fixture." },
    selectionRevision: issueClientSelectionToken({
      identity: { ...identity, sessionId: "session-bedrock" },
      clientId: "client-bedrock",
      execution,
    }),
  });
}

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Bedrock Profile",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [execution.profileId, { status: "available", definition }],
    ]),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

function admissionHandler(runtime: RuntimeFileExecutionOwner) {
  return createClientSubmitHandler({
    runtime,
    trusted: {
      identity: { ...identity, sessionId: "session-bedrock" },
      clientId: "client-bedrock",
      execution,
    },
  });
}

function stringHeader(name: string, value: string): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = nameBytes.length;
  bytes.set(nameBytes, 1);
  bytes[1 + nameBytes.length] = 7;
  view.setUint16(2 + nameBytes.length, valueBytes.length, false);
  bytes.set(valueBytes, 4 + nameBytes.length);
  return bytes;
}

function eventFrame(type: string, value: ControlObject): Uint8Array {
  const headers = [
    stringHeader(":message-type", "event"),
    stringHeader(":event-type", type),
    stringHeader(":content-type", "application/json"),
  ];
  const headerLength = headers.reduce((length, header) => length + header.length, 0);
  const headerBytes = new Uint8Array(headerLength);
  let headerOffset = 0;
  for (const header of headers) {
    headerBytes.set(header, headerOffset);
    headerOffset += header.length;
  }
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const frame = new Uint8Array(16 + headerLength + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerLength, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerLength);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}

function joinFrames(frames: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(frames.reduce((length, frame) => length + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    bytes.set(frame, offset);
    offset += frame.length;
  }
  return bytes;
}

function response(frames: readonly Uint8Array[]): Response {
  const bytes = joinFrames(frames);
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const next = bytes.slice(offset, offset + 9);
        offset += next.length;
        controller.enqueue(next);
      },
    }),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
}

function toolCall(id: string, name: string, input: ControlObject): Uint8Array[] {
  const inputJson = JSON.stringify(input);
  const split = Math.floor(inputJson.length / 2);
  return [
    eventFrame("messageStart", { role: "assistant" }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: id, name } },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 0,
      delta: { toolUse: { input: inputJson.slice(0, split) } },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 0,
      delta: { toolUse: { input: inputJson.slice(split) } },
    }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("messageStop", { stopReason: "tool_use" }),
    eventFrame("metadata", { usage: { inputTokens: 17, outputTokens: 5, totalTokens: 22 } }),
  ];
}

function revision(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

it("bedrock file loop preserves native history and current authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-bedrock-file-turn-"));
  const workspace = join(temporary, "workspace");
  const allowedFile = join(workspace, "allowed", "notes.txt");
  const privateFile = join(workspace, "private.txt");
  let journal: Journal | undefined;
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(allowedFile, initialFileText);
    writeFileSync(privateFile, "must remain private\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const approvals: ManagedFileApprovalRequest[] = [];
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        return undefined;
      },
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "allowed-read", directory: "allowed", operations: ["read"] }],
      },
      owner,
      profiles: profiles(),
      journal: openedJournal,
    });
    const submitted = await admissionHandler(runtime)(encodeSubmit("bedrock-native-history"));
    expect(result(submitted.response)).toMatchObject({
      status: "admitted",
      receipt: expect.any(Object),
    });
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("Bedrock submission did not retain its admission");

    const selection = {
      accountId: "bedrock-account-native",
      apiKey,
      region: "us-east-1",
      model: "amazon.nova-lite-v1:0",
    };
    const requests: CapturedRequest[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string")
        throw new Error("Bedrock request body was not serialized");
      requests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        headers: new Headers(init.headers),
        body: object(JSON.parse(init.body)),
      });
      if (requests.length === 1) {
        return response(toolCall("bedrock-read-allowed", "read", { path: "allowed/notes.txt" }));
      }
      if (requests.length === 2) {
        return response(
          toolCall("__sypi_bedrock_converse_file_loop_round_3__", "edit", {
            path: "allowed/notes.txt",
            expectedRevision: revision(initialFileText),
            replacement: "must not be applied\n",
          }),
        );
      }
      throw new Error("Bedrock file loop exceeded its bounded request count");
    };
    const turn = await runAdmittedBedrockConverseFileLoop({
      admitted: await startAdmitted(openedJournal, admitted),
      selection,
      journal: openedJournal,
      maxModelRequests: 3,
      maxOutputTokens: 128,
      fetcher,
    });

    expect(turn).toMatchObject({ status: "invalid-tool-batch", reason: "duplicate-call" });
    expect(turn.toolResults).toHaveLength(1);
    expect(turn.toolResults[0]?.result).toMatchObject({
      status: "completed",
      operation: "read",
      text: initialFileText,
    });
    expect(approvals).toEqual([]);
    expect(readFileSync(allowedFile, "utf8")).toBe(initialFileText);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://bedrock-runtime.us-east-1.amazonaws.com/model/amazon.nova-lite-v1%3A0/converse-stream",
      "https://bedrock-runtime.us-east-1.amazonaws.com/model/amazon.nova-lite-v1%3A0/converse-stream",
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${apiKey}`,
      `Bearer ${apiKey}`,
    ]);
    expect(requests.every(({ body }) => object(body["inferenceConfig"])["maxTokens"] === 128)).toBe(
      true,
    );
    expect(turn.responses[0]?.usage).toEqual({ inputTokens: 17, outputTokens: 5, totalTokens: 22 });

    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation))
      throw new Error("Bedrock continuation omitted native messages");
    expect(continuation).toHaveLength(3);
    expect(object(continuation[0])).toEqual({
      role: "user",
      content: [{ text: "Read the admitted Bedrock fixture." }],
    });
    expect(object(continuation[1])).toMatchObject({
      role: "assistant",
      content: [
        {
          toolUse: {
            toolUseId: "bedrock-read-allowed",
            name: "read",
            input: { path: "allowed/notes.txt" },
          },
        },
      ],
    });
    const toolResultMessage = object(continuation[2]);
    expect(toolResultMessage["role"]).toBe("user");
    const resultBlocks = toolResultMessage["content"];
    if (!Array.isArray(resultBlocks))
      throw new Error("Bedrock continuation omitted native tool result");
    const nativeResult = object(object(resultBlocks[0])["toolResult"]);
    expect(nativeResult).toMatchObject({ toolUseId: "bedrock-read-allowed" });
    const resultContent = nativeResult["content"];
    if (!Array.isArray(resultContent) || resultContent.length !== 1) {
      throw new Error("Bedrock tool result content was malformed");
    }
    const resultText = object(resultContent[0])["text"];
    if (typeof resultText !== "string") throw new Error("Bedrock tool result text was missing");
    expect(JSON.parse(resultText)).toMatchObject({
      status: "completed",
      text: initialFileText,
    });
    expect(JSON.stringify(turn)).not.toContain(apiKey);

    for (const changedSelection of [
      { ...selection, region: "us-west-2" },
      { ...selection, model: "amazon.nova-lite-v1:1" },
      { ...selection, accountId: "different-bedrock-account" },
    ]) {
      const changedSequence = `bedrock-binding-${requests.length}-${changedSelection.region}-${changedSelection.model}-${changedSelection.accountId}`;
      const changedAdmission = await admissionHandler(runtime)(encodeSubmit(changedSequence));
      expect(result(changedAdmission.response)).toMatchObject({
        status: "admitted",
        receipt: expect.any(Object),
      });
      if (!changedAdmission.admitted) throw new Error("changed Bedrock binding was not admitted");
      const changedTurn = await runAdmittedBedrockConverseFileLoop({
        admitted: await startAdmitted(openedJournal, changedAdmission.admitted),
        selection: changedSelection,
        journal: openedJournal,
        maxModelRequests: 1,
        maxOutputTokens: 128,
        fetcher,
      });
      expect(changedTurn.status).toBe("context-unavailable");
      expect(requests).toHaveLength(2);
    }
    expect(readFileSync(privateFile, "utf8")).toBe("must remain private\n");
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("stopped Bedrock text continues in the next message without settling unknown effects", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stopped-bedrock-text-"));
  let journal: Journal | undefined;
  try {
    const workspace = join(temporary, "workspace");
    mkdirSync(workspace);
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    let persistedAssistantRecord: ConversationRecord | undefined;
    const monitoredJournal: OpenJournal = {
      ...openedJournal,
      conversation: {
        ...openedJournal.conversation,
        appendRecord: async (input) => {
          const persistedRecord = await openedJournal.conversation.appendRecord(input);
          if (persistedRecord.kind === "assistant-message")
            persistedAssistantRecord = persistedRecord;
          return persistedRecord;
        },
      },
    };
    journal = monitoredJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner,
      profiles: profiles(),
      journal: monitoredJournal,
    });
    const submitted = await admissionHandler(runtime)(encodeSubmit("stopped-text"));
    expect(result(submitted.response)["status"]).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("Bedrock stop test did not retain its admission");

    const selection = {
      accountId: "stopped-bedrock-account",
      apiKey: "stopped-bedrock-key",
      model: "amazon.nova-lite-v1:0",
      region: "us-east-1",
    };
    const stop = new AbortController();
    let requests = 0;
    const input = {
      admitted: await startAdmitted(monitoredJournal, admitted),
      selection,
      journal: monitoredJournal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      signal: stop.signal,
      onProgress: (text: string) => {
        if (text === "Stopped Bedrock text.") stop.abort();
      },
      fetcher: async (): Promise<Response> => {
        requests++;
        const frames = [
          eventFrame("messageStart", { role: "assistant" }),
          eventFrame("contentBlockStart", {
            contentBlockIndex: 0,
            start: {
              reasoningContent: {
                reasoningText: { text: "private reasoning", signature: "private signature" },
              },
            },
          }),
          eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
          eventFrame("contentBlockStart", {
            contentBlockIndex: 1,
            start: { toolUse: { toolUseId: "unfinished-call", name: "read" } },
          }),
          eventFrame("contentBlockDelta", {
            contentBlockIndex: 1,
            delta: { toolUse: { input: '{"path":"' } },
          }),
          eventFrame("contentBlockDelta", {
            contentBlockIndex: 2,
            delta: { text: "Stopped Bedrock text." },
          }),
        ];
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stop.signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
                once: true,
              });
              controller.enqueue(joinFrames(frames));
            },
          }),
          { headers: { "content-type": "application/vnd.amazon.eventstream" } },
        );
      },
    };
    const turnPromise = runAdmittedBedrockConverseFileLoop(input);
    expect(runAdmittedBedrockConverseFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn).toMatchObject({
      status: "stopped",
      toolResults: [],
      responses: [{ status: "unknown", text: "Stopped Bedrock text." }],
    });
    expect(requests).toBe(1);

    const submissionScope = admitted.admission.scope;
    const receipt = await openedJournal.readSubmission(submissionScope);
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({
      effectId: "__sypi_bedrock_converse_file_loop_round_1__",
      outcome: null,
      recovery: "outcome-unknown",
    });
    const conversationScope = {
      ...submissionScope,
      profileId: admitted.admission.profileId,
    };
    const firstCut = await openedJournal.conversation.readRequestCut(
      conversationScope,
      "__sypi_bedrock_converse_file_loop_round_1__",
    );
    if (!firstCut) throw new Error("Bedrock request did not capture its canonical history");
    expect(await openedJournal.conversation.readLatestAssistantText(conversationScope)).toBe(
      "Stopped Bedrock text.",
    );
    await expect(
      openedJournal.conversation.captureRequestCut({
        ...conversationScope,
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        requestId: "__sypi_bedrock_converse_file_loop_round_2__",
      }),
    ).rejects.toThrow("completed conversation submissions cannot start another request");
    expect(persistedAssistantRecord).toMatchObject({
      ...conversationScope,
      kind: "assistant-message",
      content: { text: "Stopped Bedrock text." },
      provider: {
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        opaque: [{ text: "Stopped Bedrock text." }],
      },
    });
    expect(persistedAssistantRecord?.provider?.opaque).toEqual([{ text: "Stopped Bedrock text." }]);
    await expect(
      openedJournal.conversation.readLatestAssistantText({
        ...conversationScope,
        profileId: "other-profile",
      }),
    ).rejects.toThrow("conversation submission is already bound to another profile");
    expect(await openedJournal.readSubmission(submissionScope)).toEqual(receipt);
    expect(requests).toBe(1);

    const followupBodies: ControlObject[] = [];
    const next = await admissionHandler(runtime)(encodeSubmit("after-stop"));
    expect(result(next.response)["status"]).toBe("admitted");
    if (!next.admitted) throw new Error("Bedrock follow-up did not retain its admission");
    const followup = await runAdmittedBedrockConverseFileLoop({
      admitted: await startAdmitted(monitoredJournal, next.admitted),
      selection,
      journal: monitoredJournal,
      maxModelRequests: 1,
      maxOutputTokens: 32,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        followupBodies.push(JSON.parse(init?.body as string) as ControlObject);
        return response([
          eventFrame("messageStart", { role: "assistant" }),
          eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Continued." } }),
          eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
          eventFrame("messageStop", { stopReason: "end_turn" }),
        ]);
      },
    });
    expect(followup).toMatchObject({ status: "completed", text: "Continued." });
    expect(followupBodies).toHaveLength(1);
    expect(JSON.stringify(followupBodies[0]?.["messages"])).toContain("Stopped Bedrock text.");
    expect((await openedJournal.readSubmission(submissionScope))?.effects[0]?.outcome).toBeNull();
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("Bedrock follow-up after a stop with no text keeps user and assistant turns alternating", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stopped-bedrock-empty-"));
  let journal: Journal | undefined;
  try {
    const workspace = join(temporary, "workspace");
    mkdirSync(workspace);
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner,
      profiles: profiles(),
      journal: openedJournal,
    });
    const submitted = await admissionHandler(runtime)(encodeSubmit("stopped-empty"));
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("Bedrock stop test did not retain its admission");
    const selection = {
      accountId: "stopped-bedrock-account",
      apiKey: "stopped-bedrock-key",
      model: "amazon.nova-lite-v1:0",
      region: "us-east-1",
    };
    const stop = new AbortController();
    const turn = await runAdmittedBedrockConverseFileLoop({
      admitted: await startAdmitted(openedJournal, admitted),
      selection,
      journal: openedJournal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      signal: stop.signal,
      fetcher: async (): Promise<Response> => {
        queueMicrotask(() => stop.abort());
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stop.signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
                once: true,
              });
              controller.enqueue(joinFrames([eventFrame("messageStart", { role: "assistant" })]));
            },
          }),
          { headers: { "content-type": "application/vnd.amazon.eventstream" } },
        );
      },
    });
    expect(turn.status).toBe("stopped");
    expect(
      await openedJournal.conversation.readLatestAssistantText({
        ...admitted.admission.scope,
        profileId: admitted.admission.profileId,
      }),
    ).toBeUndefined();

    const bodies: ControlObject[] = [];
    const next = await admissionHandler(runtime)(encodeSubmit("after-empty-stop"));
    if (!next.admitted) throw new Error("Bedrock follow-up did not retain its admission");
    const followup = await runAdmittedBedrockConverseFileLoop({
      admitted: await startAdmitted(openedJournal, next.admitted),
      selection,
      journal: openedJournal,
      maxModelRequests: 1,
      maxOutputTokens: 32,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(init?.body as string) as ControlObject);
        return response([
          eventFrame("messageStart", { role: "assistant" }),
          eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Continued." } }),
          eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
          eventFrame("messageStop", { stopReason: "end_turn" }),
        ]);
      },
    });
    expect(followup).toMatchObject({ status: "completed", text: "Continued." });
    const messages = withoutRequestContext(bodies[0]?.["messages"]) as {
      role: string;
      content: unknown[];
    }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.content).toHaveLength(2);
    expect(JSON.stringify(messages)).toContain("Read the admitted Bedrock fixture.");
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("oversized stopped Bedrock text closes the turn without a canonical record", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stopped-bedrock-text-"));
  // A trailing dot keeps the loop guard from scanning the whole filler on every chunk.
  const largeText = `${"x".repeat(599_999)}.`;
  let journal: Journal | undefined;
  try {
    const workspace = join(temporary, "workspace");
    mkdirSync(workspace);
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    let persistedAssistantRecord: ConversationRecord | undefined;
    const monitoredJournal: OpenJournal = {
      ...openedJournal,
      conversation: {
        ...openedJournal.conversation,
        appendRecord: async (input) => {
          const persistedRecord = await openedJournal.conversation.appendRecord(input);
          if (persistedRecord.kind === "assistant-message")
            persistedAssistantRecord = persistedRecord;
          return persistedRecord;
        },
      },
    };
    journal = monitoredJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner,
      profiles: profiles(),
      journal: monitoredJournal,
    });
    const submitted = await admissionHandler(runtime)(encodeSubmit("stopped-text"));
    expect(result(submitted.response)["status"]).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("Bedrock stop test did not retain its admission");

    const selection = {
      accountId: "stopped-bedrock-account",
      apiKey: "stopped-bedrock-key",
      model: "amazon.nova-lite-v1:0",
      region: "us-east-1",
    };
    const stop = new AbortController();
    let requests = 0;
    const input = {
      admitted: await startAdmitted(monitoredJournal, admitted),
      selection,
      journal: monitoredJournal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      signal: stop.signal,
      onProgress: (text: string) => {
        if (text === largeText) stop.abort();
      },
      fetcher: async (): Promise<Response> => {
        requests++;
        const frames = [
          eventFrame("messageStart", { role: "assistant" }),
          eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: largeText } }),
        ];
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stop.signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
                once: true,
              });
              controller.enqueue(joinFrames(frames));
            },
          }),
          { headers: { "content-type": "application/vnd.amazon.eventstream" } },
        );
      },
    };
    const turnPromise = runAdmittedBedrockConverseFileLoop(input);
    expect(runAdmittedBedrockConverseFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn.status).toBe("stopped");
    expect(turn.toolResults).toEqual([]);
    expect(turn.responses[0]?.status).toBe("unknown");
    expect(turn.responses[0]?.text.length).toBe(largeText.length);
    expect(requests).toBe(1);

    const submissionScope = admitted.admission.scope;
    const receipt = await openedJournal.readSubmission(submissionScope);
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({
      effectId: "__sypi_bedrock_converse_file_loop_round_1__",
      outcome: null,
      recovery: "outcome-unknown",
    });
    const conversationScope = {
      ...submissionScope,
      profileId: admitted.admission.profileId,
    };
    const firstCut = await openedJournal.conversation.readRequestCut(
      conversationScope,
      "__sypi_bedrock_converse_file_loop_round_1__",
    );
    if (!firstCut) throw new Error("Bedrock request did not capture its canonical history");
    expect(
      await openedJournal.conversation.readLatestAssistantText(conversationScope),
    ).toBeUndefined();
    await expect(
      openedJournal.conversation.captureRequestCut({
        ...conversationScope,
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        requestId: "__sypi_bedrock_converse_file_loop_round_2__",
      }),
    ).rejects.toThrow("completed conversation submissions cannot start another request");
    expect(persistedAssistantRecord).toBeUndefined();
    await expect(
      openedJournal.conversation.readLatestAssistantText({
        ...conversationScope,
        profileId: "other-profile",
      }),
    ).rejects.toThrow("conversation submission is already bound to another profile");
    expect(await openedJournal.readSubmission(submissionScope)).toEqual(receipt);
    expect(requests).toBe(1);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

// The scenarios run in order, each with provider turns and SQLite journal-worker round trips:
// about 0.5 s alone, but full-suite CI load slows it past the 5 s default.
it("Bedrock Converse MCP calls preserve admitted binding without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-bedrock-mcp-"));
  mkdirSync(join(directory, "workspace"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const catalogue = new CurrentMcpCatalogue("tools");
  let effects = 0;
  const invocationParameters: unknown[] = [];
  let discoveryAuthority = true;
  let unknownAfterSend = false;
  let invocationController: AbortController | undefined;
  let cancelAfterSend = false;
  const createTransport = (): CurrentMcpTransport => {
    const frames: Uint8Array[] = [];
    let receiver: ((frame: Uint8Array) => void) | undefined;
    let rejectReceiver: ((reason: Error) => void) | undefined;
    let closed = false;
    const push = (frame: Uint8Array) => {
      if (closed) return;
      if (receiver) {
        const deliver = receiver;
        receiver = undefined;
        rejectReceiver = undefined;
        deliver(frame);
      } else frames.push(frame);
    };
    return {
      send: async (frame) => {
        if (closed) throw new Error("closed");
        const call = parseRpcEnvelope(frame);
        if (call.kind !== "request") return;
        if (call.method === "initialize")
          push(
            encodeRpcResponse(call.id, {
              result: {
                protocolVersion: "2025-11-25",
                serverInfo: { name: "synthetic", version: "1" },
                capabilities: { tools: {} },
              },
            }),
          );
        if (call.method === "tools/list")
          push(
            encodeRpcResponse(call.id, {
              result: {
                tools: [
                  {
                    name: "echo",
                    description: "Echo approved input",
                    inputSchema: {
                      type: "object",
                      properties: { text: { type: "string" } },
                      required: ["text"],
                    },
                  },
                ],
              },
            }),
          );
        if (call.method === "tools/call") {
          effects++;
          invocationParameters.push(call.params);
          if (unknownAfterSend) throw new Error("synthetic uncertain effect");
          if (cancelAfterSend) {
            invocationController?.abort();
            return;
          }
          push(
            encodeRpcResponse(call.id, { result: { content: [{ type: "text", text: "safe" }] } }),
          );
        }
      },
      receive: () => {
        if (closed) return Promise.reject(new Error("closed"));
        const frame = frames.shift();
        return frame
          ? Promise.resolve(frame)
          : new Promise((resolve, reject) => {
              receiver = resolve;
              rejectReceiver = reject;
            });
      },
      close: () => {
        closed = true;
        rejectReceiver?.(new Error("closed"));
        receiver = undefined;
        rejectReceiver = undefined;
      },
    };
  };

  try {
    const [entry] = await catalogue.enable({
      source: "selected-server",
      context: "workspace",
      account: "synthetic",
      version: "1",
      generation: "1",
      enabled: true,
      signal: new AbortController().signal,
      isCurrentAuthority: () => discoveryAuthority,
      createTransport,
    });
    if (!entry) throw new Error("missing selected MCP entry");
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: join(directory, "workspace"),
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    let expectedEffects = 0;
    for (const mode of [
      "permit",
      "missing",
      "throw",
      "revoked",
      "profile",
      "run",
      "generation",
      "revision",
      "entry",
      "unselected",
      "duplicate-alias",
      "read",
      "edit",
      "write",
      "search",
      "command",
      "read_skill_resource",
      "credential-description",
      "credential-schema",
      "credential-alias",
      "unsupported-schema",
      "duplicate-call",
      "prior",
      "cancel-before",
      "disabled-before",
      "disabled-between",
      "replaced-between",
      "disabled-at-intent",
      "disabled-at-contributors",
      "unknown",
      "cancel",
      "disabled",
    ] as const) {
      discoveryAuthority = true;
      if (mode === "cancel" || mode === "disabled" || !catalogue.entries?.length) {
        // Unknown/cancelled effects retire the transport; discovery must be explicitly renewed.
        await catalogue.enable({
          source: "selected-server",
          context: "workspace",
          account: "synthetic",
          version: "1",
          generation: mode,
          enabled: true,
          signal: new AbortController().signal,
          isCurrentAuthority: () => discoveryAuthority,
          createTransport,
        });
      }
      const selectedEntry = catalogue.entries?.[0] ?? entry;
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: `session-mcp-${mode}` },
          clientId: "client-bedrock",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: `mcp-${mode}`,
          payload: { text: "Read the admitted Bedrock fixture." },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId: `session-mcp-${mode}` },
            clientId: "client-bedrock",
            execution,
          }),
        }),
      );
      const admitted = submitted.admitted;
      if (!admitted) throw new Error("missing MCP admission");
      const altered =
        mode.startsWith("credential-") || mode === "unsupported-schema" || mode === "entry"
          ? {
              ...selectedEntry,
              descriptor: {
                ...selectedEntry.descriptor,
                ...(mode === "credential-description" ? { description: apiKey } : {}),
                ...(mode === "credential-schema"
                  ? { inputSchema: { type: "object", description: apiKey } }
                  : {}),
                ...(mode === "unsupported-schema" ? { inputSchema: { type: "array" } } : {}),
              },
            }
          : selectedEntry;
      const reserved = ["read", "edit", "write", "search", "command", "read_skill_resource"];
      const invocationAuthorizations: Parameters<
        NonNullable<SelectedMcpTool["authorizeInvocation"]>
      >[0][] = [];
      const observations: ContributorObservation[] = [];
      const binding: SelectedMcpTool = {
        alias:
          mode === "credential-alias" ? apiKey : reserved.includes(mode) ? mode : "selected_echo",
        catalogue,
        entry: altered,
        execution: {
          ...admitted.execution,
          ...(mode === "profile" ? { profileId: "other" } : {}),
          ...(mode === "run" ? { runId: "other" } : {}),
          ...(mode === "generation" ? { generation: "other" } : {}),
          ...(mode === "revision" ? { configRevision: "other" } : {}),
        },
        ...(mode === "missing"
          ? {}
          : {
              authorizeInvocation: (input) => {
                invocationAuthorizations.push(input);
                if (mode === "throw") throw new Error("unavailable");
                return mode !== "revoked";
              },
            }),
      };
      invocationController = new AbortController();
      if (mode === "cancel-before") invocationController.abort();
      cancelAfterSend = mode === "cancel";
      unknownAfterSend = mode === "unknown";
      if (mode === "disabled") discoveryAuthority = false;
      if (mode === "disabled-before") catalogue.disable();
      const requests: CapturedRequest[] = [];
      let intentBarrierCalls = 0;
      let contributorBarrierCalls = 0;
      let replacementCalls = 0;
      const requestJournal =
        mode === "disabled-at-intent"
          ? {
              ...journal,
              recordIntent: async (...args: Parameters<typeof journal.recordIntent>) => {
                const receipt = await journal.recordIntent(...args);
                intentBarrierCalls++;
                catalogue.disable();
                return receipt;
              },
            }
          : journal;
      const invoke = async () =>
        runAdmittedBedrockConverseFileLoop({
          admitted: await startAdmitted(requestJournal, admitted),
          journal: requestJournal,
          recordContributors: (observation) => {
            observations.push(observation);
            if (mode === "disabled-at-contributors") {
              contributorBarrierCalls++;
              catalogue.disable();
            }
          },
          selection: {
            accountId: "synthetic",
            apiKey,
            region: "us-east-1",
            model: "amazon.nova-lite-v1:0",
          },
          maxModelRequests: 2,
          maxOutputTokens: 128,
          ...(invocationController ? { signal: invocationController.signal } : {}),
          mcpTools:
            mode === "unselected"
              ? []
              : mode === "duplicate-alias"
                ? [binding, binding]
                : [binding],
          fetcher: async (url, init) => {
            if (typeof init?.body !== "string")
              throw new Error("Bedrock request body was not serialized");
            const body = object(JSON.parse(init.body));
            const headers = new Headers(init?.headers);
            requests.push({
              url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
              headers,
              body,
            });
            if (
              requests.length === 1 &&
              (mode === "disabled-between" || mode === "replaced-between")
            ) {
              if (mode === "disabled-between") catalogue.disable();
              else {
                await catalogue.enable({
                  source: "selected-server",
                  context: "workspace",
                  account: "synthetic",
                  version: "1",
                  generation: "replacement",
                  enabled: true,
                  signal: new AbortController().signal,
                  isCurrentAuthority: () => discoveryAuthority,
                  createTransport,
                });
              }
              replacementCalls += mode === "replaced-between" ? 1 : 0;
              return response(toolCall("read-call", "read", { path: "missing.txt", range: null }));
            }
            if (requests.length === 1 && mode === "prior")
              await journal.recordIntent(admitted.admission.scope, "mcp-call", { kind: "prior" });
            if (requests.length === 1 || mode === "duplicate-call")
              return response(toolCall("mcp-call", "selected_echo", { text: "safe" }));
            return response([
              eventFrame("messageStart", { role: "assistant" }),
              eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "done" } }),
              eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
              eventFrame("messageStop", { stopReason: "end_turn" }),
            ]);
          },
        });
      const declarationRefusal =
        mode.startsWith("credential-") ||
        mode === "duplicate-alias" ||
        reserved.includes(mode) ||
        mode === "unsupported-schema";
      const expectedError = mode.startsWith("credential-")
        ? "MCP tool declaration contains a selected credential"
        : mode === "unsupported-schema"
          ? "MCP tool declaration is unsupported by Bedrock Converse"
          : declarationRefusal
            ? "MCP tool alias is invalid or duplicated"
            : undefined;
      let rejection: unknown;
      let turn: Awaited<ReturnType<typeof invoke>> | undefined;
      let cached: Awaited<ReturnType<typeof invoke>> | undefined;
      let requestCountBeforeCached = 0;
      let authorizationCountBeforeCached = 0;
      let permitEvidence: unknown;
      let deniedStatus: string | undefined;
      let uncertainEvidence: unknown;
      if (declarationRefusal) {
        try {
          await invoke();
        } catch (error) {
          rejection = error;
        }
      } else {
        turn = await invoke();
        if (
          mode === "permit" ||
          mode === "duplicate-call" ||
          mode === "cancel" ||
          mode === "unknown"
        )
          expectedEffects++;
        if (mode === "permit") {
          const definitions = observations[0]?.contributors.filter(
            (item) => item.redacted.kind === "tool-definition",
          );
          const tools = object(requests[0]?.body["toolConfig"])["tools"];
          const messages = requests[1]?.body["messages"];
          if (!Array.isArray(messages)) throw new Error("missing native history");
          const blocks = object(messages[2])["content"];
          if (!Array.isArray(blocks)) throw new Error("missing native tool result");
          const native = object(object(blocks[0])["toolResult"]);
          const content = native["content"];
          if (!Array.isArray(content)) throw new Error("missing tool result text");
          const text = object(content[0])["text"];
          if (typeof text !== "string") throw new Error("missing native tool result text string");
          const recorded = await journal.readSubmission(admitted.admission.scope);
          permitEvidence = {
            authorizationCount: invocationAuthorizations.length,
            mcpSource: definitions?.at(-1)?.sourceId,
            builtinReadSource: definitions?.some(
              (item) => item.sourceId === "builtin-tool-v1:read",
            ),
            definition: Array.isArray(tools) ? tools.at(-1) : undefined,
            assistant: messages[1],
            resultRole: object(messages[2])["role"],
            resultId: native["toolUseId"],
            result: JSON.parse(text),
            outcome: recorded?.effects.find((effect) => effect.effectId === "mcp-call")?.outcome,
          };
        } else if (
          ![
            "duplicate-call",
            "prior",
            "cancel-before",
            "cancel",
            "unknown",
            "disabled-between",
            "replaced-between",
            "disabled-at-intent",
            "disabled-at-contributors",
          ].includes(mode)
        ) {
          deniedStatus = turn.toolResults[0]?.result.status;
        }
        if (mode === "unknown" || mode === "cancel") {
          const recorded = await journal.readSubmission(admitted.admission.scope);
          uncertainEvidence = {
            recovery: recorded?.effects.find((effect) => effect.effectId === "mcp-call")?.recovery,
            requests: requests.length,
          };
        }
        requestCountBeforeCached = requests.length;
        authorizationCountBeforeCached = invocationAuthorizations.length;
        cached = await invoke();
      }
      const expectedAuthorization = {
        entry: selectedEntry,
        execution: admitted.execution,
        scope: admitted.admission.scope,
        arguments: { text: "safe" },
      };
      expect(rejection instanceof Error ? rejection.message : rejection).toBe(expectedError);
      expect(turn?.status).toBe(
        declarationRefusal
          ? undefined
          : mode === "disabled-at-intent" || mode === "disabled-at-contributors"
            ? "context-unavailable"
            : mode === "duplicate-call"
              ? "invalid-tool-batch"
              : mode === "cancel-before"
                ? "stopped"
                : mode === "prior" || mode === "cancel" || mode === "unknown"
                  ? "reconciliation-required"
                  : "completed",
      );
      expect(invocationAuthorizations).toEqual(
        invocationAuthorizations.map(() => expectedAuthorization),
      );
      expect(invocationAuthorizations.map((input) => input.entry === selectedEntry)).toEqual(
        invocationAuthorizations.map(() => true),
      );
      expect(permitEvidence).toEqual(
        mode === "permit"
          ? {
              authorizationCount: 2,
              mcpSource: "unknown",
              builtinReadSource: true,
              definition: {
                toolSpec: {
                  name: "selected_echo",
                  description: entry.descriptor["description"],
                  inputSchema: { json: entry.descriptor["inputSchema"] },
                },
              },
              assistant: {
                role: "assistant",
                content: [
                  {
                    toolUse: {
                      toolUseId: "mcp-call",
                      name: "selected_echo",
                      input: { text: "safe" },
                    },
                  },
                ],
              },
              resultRole: "user",
              resultId: "mcp-call",
              result: {
                status: "completed",
                operation: "mcp-tool",
                value: { content: [{ type: "text", text: "safe" }] },
              },
              outcome: "completed",
            }
          : undefined,
      );
      expect(deniedStatus).toBe(
        !declarationRefusal &&
          ![
            "permit",
            "duplicate-call",
            "prior",
            "cancel-before",
            "cancel",
            "unknown",
            "disabled-between",
            "replaced-between",
            "disabled-at-intent",
            "disabled-at-contributors",
          ].includes(mode)
          ? "denied"
          : undefined,
      );
      expect(uncertainEvidence).toEqual(
        mode === "unknown" || mode === "cancel"
          ? { recovery: "outcome-unknown", requests: 1 }
          : undefined,
      );
      let discoveryEvidence: unknown;
      let replacementEvidence: unknown;
      let barrierEvidence: unknown;
      const discoveryMode =
        mode === "disabled-before" ||
        mode === "disabled" ||
        mode === "disabled-between" ||
        mode === "replaced-between";
      const barrierMode = mode === "disabled-at-intent" || mode === "disabled-at-contributors";
      if (discoveryMode) {
        const advertised = requests.map(({ body }) => {
          const tools = object(body["toolConfig"])["tools"];
          if (!Array.isArray(tools)) throw new Error("missing native tool declarations");
          return tools.map((tool) => object(object(tool)["toolSpec"])["name"]);
        });
        discoveryEvidence = {
          selected: advertised.map((names) => names.includes("selected_echo")),
          builtinRead: advertised.every((names) => names.includes("read")),
        };
      }
      if (mode === "replaced-between") {
        replacementEvidence = {
          callbackCalls: replacementCalls,
          replaced: catalogue.entries?.[0] !== selectedEntry,
          generation: catalogue.entries?.[0]?.provenance.generation,
        };
      }
      if (barrierMode) {
        const recorded = await journal.readSubmission(admitted.admission.scope);
        barrierEvidence = {
          intentBarrierCalls,
          contributorBarrierCalls,
          contributorCalls: observations.length,
          requests: requests.length,
          authorizations: invocationAuthorizations.length,
          outcome: recorded?.effects.find(
            (effect) => effect.effectId === `${LOOP_REQUEST_PREFIX}1__`,
          )?.outcome,
          toolDefinitions: observations[0]?.contributors.some(
            (item) => item.redacted.kind === "tool-definition",
          ),
        };
      }
      expect(discoveryEvidence).toEqual(
        discoveryMode
          ? {
              selected:
                mode === "disabled-between" || mode === "replaced-between"
                  ? [true, false]
                  : [false, false],
              builtinRead: true,
            }
          : undefined,
      );
      expect(replacementEvidence).toEqual(
        mode === "replaced-between"
          ? {
              callbackCalls: 1,
              replaced: true,
              generation: "replacement",
            }
          : undefined,
      );
      expect(barrierEvidence).toEqual(
        barrierMode
          ? {
              intentBarrierCalls: mode === "disabled-at-intent" ? 1 : 0,
              contributorBarrierCalls: mode === "disabled-at-contributors" ? 1 : 0,
              contributorCalls: 1,
              requests: 0,
              authorizations: 0,
              outcome: "cancelled",
              toolDefinitions: true,
            }
          : undefined,
      );
      expect(JSON.stringify(turn) ?? "").not.toContain(apiKey);
      expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual(
        requests.map(() => `Bearer ${apiKey}`),
      );
      expect(cached).toBe(turn);
      expect(requests).toHaveLength(requestCountBeforeCached);
      expect(invocationAuthorizations).toHaveLength(authorizationCountBeforeCached);
      expect(invocationParameters).toEqual(
        invocationParameters.map(() => ({
          name: "echo",
          arguments: { text: "safe" },
          _meta: anyMeta,
        })),
      );
      expect(effects).toBe(expectedEffects);
    }
  } finally {
    catalogue.disable();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("stopping the Bedrock tool phase keeps paired history for the next message", async () => {
  // The run stops between two reads, so they must run one after the other.
  setParallelReads(false);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-bedrock-tool-stop-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(file, initialFileText);
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const stopAfterRead = new AbortController();
    const stoppingJournal: OpenJournal = {
      ...openedJournal,
      recordResult: async (scope, effectId, outcome) => {
        const recorded = await openedJournal.recordResult(scope, effectId, outcome);
        if (effectId === "call-read-1" && outcome === "completed") stopAfterRead.abort();
        return recorded;
      },
    };
    let enterApproval!: () => void;
    let decideApproval!: (approval: undefined) => void;
    const approvalEntered = new Promise<void>((resolve) => (enterApproval = resolve));
    const approvalDecision = new Promise<undefined>((resolve) => (decideApproval = resolve));
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => {
        enterApproval();
        return approvalDecision;
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "workspace-access", directory: "allowed", operations: ["read", "edit"] }],
      },
      owner,
      profiles: profiles(),
      journal: stoppingJournal,
    });
    const admit = async (sequenceId: string, sessionId: string) => {
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId },
          clientId: "client-bedrock",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: sequenceId,
          payload: { text: "Read the admitted Bedrock fixture." },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId },
            clientId: "client-bedrock",
            execution,
          }),
        }),
      );
      expect(result(submitted.response)).toMatchObject({
        status: "admitted",
        receipt: expect.any(Object),
      });
      if (!submitted.admitted) throw new Error("Bedrock submission did not retain its admission");
      return submitted.admitted;
    };
    const selection = {
      accountId: "bedrock-account-tool-stop",
      apiKey,
      region: "us-east-1",
      model: "amazon.nova-lite-v1:0",
    };
    // Several tool-use blocks in one assistant message.
    const block = (index: number, id: string, name: string, input: ControlObject): Uint8Array[] => [
      eventFrame("contentBlockStart", {
        contentBlockIndex: index,
        start: { toolUse: { toolUseId: id, name } },
      }),
      eventFrame("contentBlockDelta", {
        contentBlockIndex: index,
        delta: { toolUse: { input: JSON.stringify(input) } },
      }),
      eventFrame("contentBlockStop", { contentBlockIndex: index }),
    ];
    const readBlock = (index: number, id: string) =>
      block(index, id, "read", { path: "allowed/notes.txt" });
    const calls = (blocks: Uint8Array[][]): Response =>
      response([
        eventFrame("messageStart", { role: "assistant" }),
        ...blocks.flat(),
        eventFrame("messageStop", { stopReason: "tool_use" }),
        eventFrame("metadata", { usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }),
      ]);
    const continueSession = async (sequenceId: string, sessionId: string) => {
      let messages: ControlObject[] = [];
      const next = await runAdmittedBedrockConverseFileLoop({
        admitted: await startAdmitted(stoppingJournal, await admit(sequenceId, sessionId)),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        maxOutputTokens: 32,
        fetcher: async (_url: unknown, init?: RequestInit) => {
          messages = object(JSON.parse(init?.body as string))["messages"] as ControlObject[];
          return response([
            eventFrame("messageStart", { role: "assistant" }),
            eventFrame("contentBlockDelta", {
              contentBlockIndex: 0,
              delta: { text: "continued" },
            }),
            eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
            eventFrame("messageStop", { stopReason: "end_turn" }),
          ]);
        },
      });
      expect(next).toMatchObject({ status: "completed", text: "continued" });
      const blocks = messages.flatMap((message) => message["content"] as ControlObject[]);
      const results = blocks.flatMap((entry) =>
        entry["toolResult"] ? [object(entry["toolResult"])] : [],
      );
      return {
        used: blocks.flatMap((entry) =>
          entry["toolUse"] ? [object(entry["toolUse"])["toolUseId"]] : [],
        ),
        answered: results.map((entry) => entry["toolUseId"]),
        payloads: results.map(
          (entry) =>
            JSON.parse(
              object((entry["content"] as ControlObject[])[0])["text"] as string,
            ) as unknown,
        ),
      };
    };

    // Stop while a call waits for approval.
    const approvalStop = new AbortController();
    const approvalRun = runAdmittedBedrockConverseFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit("approval-stop", "session-approval-stop"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      maxOutputTokens: 32,
      signal: approvalStop.signal,
      fetcher: async () =>
        calls([
          block(0, "call-edit", "edit", {
            path: "allowed/notes.txt",
            expectedRevision: revision(initialFileText),
            replacement: "after\n",
          }),
          readBlock(1, "call-after"),
        ]),
    });
    await approvalEntered;
    approvalStop.abort();
    decideApproval(undefined);
    expect(await approvalRun).toMatchObject({
      status: "stopped",
      toolResults: [
        { callId: "call-edit", result: { status: "denied", reason: "stopped" } },
        { callId: "call-after", result: { status: "denied", reason: "stopped" } },
      ],
    });
    expect(readFileSync(file, "utf8")).toBe(initialFileText);
    const afterApproval = await continueSession("approval-next", "session-approval-stop");
    expect(afterApproval.used).toEqual(["call-edit", "call-after"]);
    expect(afterApproval.answered).toEqual(["call-edit", "call-after"]);
    expect(afterApproval.payloads[1]).toEqual({ status: "denied", reason: "stopped" });

    // Stop after the first of several calls.
    const betweenStopped = await runAdmittedBedrockConverseFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit("between-stop", "session-between-stop"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      maxOutputTokens: 32,
      signal: stopAfterRead.signal,
      fetcher: async () =>
        calls([
          readBlock(0, "call-read-1"),
          readBlock(1, "call-read-2"),
          readBlock(2, "call-read-3"),
        ]),
    });
    expect(betweenStopped).toMatchObject({
      status: "stopped",
      toolResults: [
        { callId: "call-read-1", result: { status: "completed", text: initialFileText } },
        { callId: "call-read-2", result: { status: "denied", reason: "stopped" } },
        { callId: "call-read-3", result: { status: "denied", reason: "stopped" } },
      ],
    });
    const afterBetween = await continueSession("between-next", "session-between-stop");
    const ids = ["call-read-1", "call-read-2", "call-read-3"];
    expect(afterBetween.used).toEqual(ids);
    expect(afterBetween.answered).toEqual(ids);
    expect(afterBetween.payloads[0]).toMatchObject({ status: "completed", text: initialFileText });
    expect(afterBetween.payloads[2]).toEqual({ status: "denied", reason: "stopped" });
    expect(readFileSync(file, "utf8")).toBe(initialFileText);
  } finally {
    setParallelReads(true);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
