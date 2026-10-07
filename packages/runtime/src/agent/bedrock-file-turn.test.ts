import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileDefinition, ProfileEntry, SectionSchemas } from "../profiles/resolve.ts";
import { createClientSubmitHandler } from "../sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { openJournal, type Journal } from "../storage/journal.ts";
import type { ManagedFileApprovalRequest, ManagedFileOwnerPort } from "../tools/managed-files.ts";
import { runAdmittedBedrockConverseFileLoop } from "./bedrock-file-turn.ts";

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
    execution: { ...execution },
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
  if (inputJson === undefined) throw new Error("synthetic Bedrock tool input was not JSON");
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
  const temporary = mkdtempSync(join(tmpdir(), "sypi-bedrock-file-turn-"));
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
    expect(result(submitted.response)).toEqual({ status: "admitted" });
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
      admitted,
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
      expect(result(changedAdmission.response)).toEqual({ status: "admitted" });
      if (!changedAdmission.admitted) throw new Error("changed Bedrock binding was not admitted");
      const changedTurn = await runAdmittedBedrockConverseFileLoop({
        admitted: changedAdmission.admitted,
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
