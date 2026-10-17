import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileDefinition, ProfileEntry, SectionSchemas } from "../profiles/resolve.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
  ManagedFileWriteApprovalRequest,
} from "../tools/managed-files.ts";
import { createClientSubmitHandler } from "../sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import type { ConversationRecord } from "../storage/conversation.ts";
import { openJournal, type JournalScope, type OpenJournal } from "../storage/journal.ts";
import { runAdmittedGenerateContentFileLoop } from "./generate-content-file-turn.ts";

const identity = { runtimeId: "runtime-generate-content", historyId: "history-generate-content" };
const execution: ExecutionIdentity = {
  profileId: "profile-generate-content",
  runId: "run-generate-content",
  generation: "generation-generate-content",
  configRevision: "revision-generate-content",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "GenerateContent Profile",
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

function submitFrame(sequenceId: string, text: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    execution: { ...execution },
  });
}

function submissionStatus(response: Uint8Array | undefined): string {
  if (!response) throw new Error("client submit handler omitted its response");
  const envelope = parseRpcEnvelope(response);
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error("client submit did not return a successful response");
  }
  if (!isObject(envelope.result)) throw new Error("client submit status was malformed");
  const status = envelope.result["status"];
  if (typeof status !== "string") throw new Error("client submit status was missing");
  return status;
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: ControlValue | undefined): ControlObject {
  if (!isObject(value)) throw new Error("expected a native GenerateContent object");
  return value;
}

function list(value: ControlValue | undefined): readonly ControlValue[] {
  if (!Array.isArray(value)) throw new Error("expected native GenerateContent parts");
  return value;
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function revision(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function candidateChunk(parts: readonly ControlObject[], finish = false): ControlObject {
  return {
    index: 0,
    content: { role: "model", parts },
    ...(finish ? { finishReason: "STOP" } : {}),
  };
}

function streamedResponse(events: readonly ControlObject[]): Response {
  const bytes = new TextEncoder().encode(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  );
  const emoji = new TextEncoder().encode("📝");
  const emojiStart = bytes.findIndex((_, index) =>
    emoji.every((part, partIndex) => bytes[index + partIndex] === part),
  );
  const firstSplit = emojiStart < 0 ? Math.min(13, bytes.length) : emojiStart + 2;
  const chunks = [bytes.slice(0, firstSplit)];
  for (let offset = firstSplit; offset < bytes.length; offset += 7) {
    chunks.push(bytes.slice(offset, offset + 7));
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function interruptedGenerateContentResponse(signal: AbortSignal): Response {
  const event: ControlObject = {
    candidates: [
      {
        index: 0,
        content: {
          role: "model",
          parts: [
            { text: "Private Generate Content thought.", thought: true },
            { text: "Stopped Generate Content text.", thoughtSignature: "opaque-reasoning" },
            {
              functionCall: {
                id: "unfinished-call",
                name: "write",
                args: { path: "unused.txt" },
              },
              thoughtSignature: "opaque-call-signature",
            },
          ],
        },
      },
    ],
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
        once: true,
      });
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function candidateEvent(parts: readonly ControlObject[], finish = true): ControlObject {
  return { candidates: [candidateChunk(parts, finish)] };
}

it("admitted GenerateContent writes use scoped create approval", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-admitted-generate-content-write-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "created.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const approvals: ManagedFileWriteApprovalRequest[] = [];
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async (request) => {
        approvals.push(request);
        return { approvalId: "approved-write", approvalBinding: request.approvalBinding };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "workspace-write", directory: "allowed", operations: ["write"] }],
      },
      owner,
      profiles: profiles(),
      journal: openedJournal,
    });
    const submitted = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-generate-content-write" },
        clientId: "client-generate-content",
        execution,
      },
    })(submitFrame("generate-content-write-create", "create a notes file"));
    expect(submissionStatus(submitted.response)).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("GenerateContent write did not retain its admission");

    const selection = {
      accountId: "generate-content-write-account",
      apiKey: "generate-content-write-key",
      model: "gemini-test",
    };
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      requestBodies.push(requestBody(init));
      return requestBodies.length === 1
        ? streamedResponse([
            candidateEvent([
              {
                functionCall: {
                  id: "native-write-call",
                  name: "write",
                  args: {
                    path: "allowed/created.txt",
                    mode: "create",
                    expectedRevision: "target-absent",
                    content: "created by GenerateContent\n",
                  },
                },
              },
            ]),
          ])
        : streamedResponse([candidateEvent([{ text: "Created the file." }])]);
    };
    const turn = await runAdmittedGenerateContentFileLoop({
      admitted,
      selection,
      journal: openedJournal,
      maxModelRequests: 2,
      maxOutputTokens: 48,
      fetcher,
    });

    expect(turn).toMatchObject({ status: "completed", text: "Created the file." });
    expect(readFileSync(file, "utf8")).toBe("created by GenerateContent\n");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      operation: "create",
      expectedRevision: null,
      path: "allowed/created.txt",
      replacement: "created by GenerateContent\n",
      execution: admitted.execution,
      journalScope: admitted.admission.scope,
    });
    const toolGroups = requestBodies[0]?.["tools"] as readonly ControlObject[] | undefined;
    const declarations = toolGroups?.[0]?.["functionDeclarations"] as
      | readonly ControlObject[]
      | undefined;
    expect(declarations?.map((tool) => tool["name"])).toEqual(["read", "edit", "write"]);
    const contents = requestBodies[1]?.["contents"] as readonly ControlValue[] | undefined;
    const resultParts = list(record(contents?.[2])["parts"]);
    expect(record(record(resultParts[0])["functionResponse"])["response"]).toMatchObject({
      status: "completed",
      operation: "write",
      mode: "create",
    });
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("admitted GenerateContent loops preserve native tool pairs", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-admitted-generate-content-loop-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  let journal: OpenJournal | undefined;
  let releaseFirst: (() => void) | undefined;
  const outstanding: Promise<unknown>[] = [];
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(file, "before\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    const providerIntents: {
      readonly scope: JournalScope;
      readonly effectId: string;
      readonly operation: ControlValue;
    }[] = [];
    const monitoredJournal: OpenJournal = {
      build: openedJournal.build,
      conversation: openedJournal.conversation,
      admit: (input) => openedJournal.admit(input),
      recordIntent: (scope, effectId, operation) => {
        if (effectId.startsWith("__sypi_generate_content_file_loop_round_")) {
          providerIntents.push({ scope, effectId, operation });
        }
        return openedJournal.recordIntent(scope, effectId, operation);
      },
      recordResult: (scope, effectId, outcome) =>
        openedJournal.recordResult(scope, effectId, outcome),
      readSubmission: (scope) => openedJournal.readSubmission(scope),
      discoverSubmissions: (historyIdentity, targetClientId) =>
        openedJournal.discoverSubmissions(historyIdentity, targetClientId),
      lastSequence: () => openedJournal.lastSequence(),
      close: () => openedJournal.close(),
    };
    journal = monitoredJournal;

    const approvals: ManagedFileApprovalRequest[] = [];
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        return { approvalId: `approval-${request.callId}` };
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
      journal,
    });
    const admit = async (sequenceId: string, text: string, sessionId: string) => {
      const submit = createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId },
          clientId: "client-generate-content",
          execution,
        },
      });
      const submitted = await submit(submitFrame(sequenceId, text));
      expect(submissionStatus(submitted.response)).toBe("admitted");
      if (!submitted.admitted) throw new Error("client handler did not retain admission");
      return submitted.admitted;
    };

    const admitted = await admit(
      "generate-content-main",
      "read and update the managed file",
      "session-generate-content-main",
    );
    const selection = {
      accountId: "generate-content-account",
      apiKey: "synthetic-generate-content-key",
      model: "gemini-test",
    };
    const readTextPart: ControlObject = { text: "Checking 📝 the file." };
    const readCallPart: ControlObject = {
      functionCall: {
        id: "native-read-call-1",
        name: "read",
        args: { path: "allowed/notes.txt" },
      },
      thoughtSignature: "opaque-read-signature",
      partMetadata: { preserve: ["native", 7] },
    };
    const editCallPart: ControlObject = {
      functionCall: {
        name: "edit",
        args: {
          path: "allowed/notes.txt",
          expectedRevision: revision("before\n"),
          replacement: "after\n",
        },
      },
      thoughtSignature: "opaque-edit-signature",
      partMetadata: { preserve: { reason: "no-wire-id" } },
    };
    const requestBodies: Record<string, unknown>[] = [];
    const requestUrls: string[] = [];
    const requestHeaders: Headers[] = [];
    let mainRequests = 0;
    let signalFirstRequest!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      signalFirstRequest = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const fetcher: typeof fetch = async (url, init) => {
      mainRequests++;
      requestUrls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
      requestBodies.push(requestBody(init));
      requestHeaders.push(new Headers(init?.headers));
      if (mainRequests === 1) {
        signalFirstRequest();
        await firstGate;
        return streamedResponse([
          { candidates: [candidateChunk([readTextPart])] },
          candidateEvent([readCallPart]),
          { usageMetadata: { totalTokenCount: 11 } },
        ]);
      }
      if (mainRequests === 2) return streamedResponse([candidateEvent([editCallPart])]);
      if (mainRequests === 3) {
        return streamedResponse([candidateEvent([{ text: "Updated the approved file." }])]);
      }
      throw new Error("GenerateContent loop exceeded its captured request ceiling");
    };
    const mainInput = {
      admitted,
      selection,
      journal,
      maxModelRequests: 4,
      maxOutputTokens: 64,
      fetcher,
    };
    const mainPromise = runAdmittedGenerateContentFileLoop(mainInput);
    outstanding.push(mainPromise);
    expect(runAdmittedGenerateContentFileLoop(mainInput)).toBe(mainPromise);
    await firstEntered;
    selection.accountId = "mutated-account";
    selection.apiKey = "mutated-key";
    selection.model = "mutated-model";
    mainInput.maxModelRequests = 1;
    mainInput.maxOutputTokens = 1;
    releaseFirst?.();

    const mainResult = await mainPromise;
    expect(mainResult).toMatchObject({ status: "completed", text: "Updated the approved file." });
    expect(mainRequests).toBe(3);
    expect(readFileSync(file, "utf8")).toBe("after\n");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.execution).toEqual(admitted.execution);
    expect(approvals[0]).toMatchObject({
      grantId: "workspace-access",
      path: "allowed/notes.txt",
      expectedRevision: revision("before\n"),
      replacement: "after\n",
    });
    expect(approvals[0]?.callId).toMatch(/^generate-content-internal-call-/u);
    expect(requestUrls).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse",
    ]);
    expect(requestHeaders.map((headers) => headers.get("x-goog-api-key"))).toEqual([
      "synthetic-generate-content-key",
      "synthetic-generate-content-key",
      "synthetic-generate-content-key",
    ]);
    expect(requestBodies.map((body) => body["generationConfig"])).toEqual([
      { candidateCount: 1, maxOutputTokens: 64 },
      { candidateCount: 1, maxOutputTokens: 64 },
      { candidateCount: 1, maxOutputTokens: 64 },
    ]);
    expect(requestBodies[0]?.["contents"]).toEqual([
      { role: "user", parts: [{ text: "read and update the managed file" }] },
    ]);
    const secondContents = requestBodies[1]?.["contents"] as ControlValue[] | undefined;
    expect(secondContents).toHaveLength(3);
    const secondModelParts = list(record(secondContents?.[1])["parts"]);
    expect(record(secondModelParts[1])).toEqual(readCallPart);
    const readResponseParts = list(record(secondContents?.[2])["parts"]);
    const readResponsePart = record(readResponseParts[0]);
    expect(readResponsePart["functionResponse"]).toMatchObject({
      id: "native-read-call-1",
      name: "read",
      response: {
        status: "completed",
        operation: "read",
        text: "before\n",
        revision: revision("before\n"),
      },
    });
    const thirdContents = requestBodies[2]?.["contents"] as ControlValue[] | undefined;
    expect(thirdContents).toHaveLength(5);
    const thirdModelParts = list(record(thirdContents?.[3])["parts"]);
    expect(record(thirdModelParts[0])).toEqual(editCallPart);
    const editResponseParts = list(record(thirdContents?.[4])["parts"]);
    const editResponsePart = record(editResponseParts[0]);
    const editResponse = record(editResponsePart["functionResponse"]);
    expect(Object.hasOwn(editResponse, "id")).toBe(false);
    expect(editResponse).toMatchObject({
      name: "edit",
      response: { status: "completed", operation: "edit", revision: revision("after\n") },
    });
    expect(requestBodies[0]?.["tools"]).toMatchObject([
      {
        functionDeclarations: [
          { name: "read", parametersJsonSchema: { required: ["path"] } },
          {
            name: "edit",
            parametersJsonSchema: { required: ["path", "expectedRevision", "replacement"] },
          },
        ],
      },
    ]);
    for (const [index, requestId] of [1, 2, 3].entries()) {
      const intent = providerIntents.find(
        (candidate) =>
          candidate.effectId === `__sypi_generate_content_file_loop_round_${requestId}__`,
      );
      expect(intent?.scope).toEqual(admitted.admission.scope);
      expect(intent?.operation).toMatchObject({
        kind: "generate-content-file-turn",
        phase: "loop-round",
        accountId: "generate-content-account",
        model: "gemini-test",
        body: requestBodies[index],
      });
      expect(JSON.stringify(intent?.operation)).not.toContain("synthetic-generate-content-key");
    }
    expect(mainResult.toolResults).toMatchObject([
      { callId: "native-read-call-1", result: { status: "completed", operation: "read" } },
      { result: { status: "completed", operation: "edit" } },
    ]);
    const mainReceipt = await journal.readSubmission(admitted.admission.scope);
    expect(mainReceipt?.effects.map(({ effectId }) => effectId)).toEqual(
      expect.arrayContaining([
        "__sypi_generate_content_file_loop_round_1__",
        "native-read-call-1",
        "__sypi_generate_content_file_loop_round_2__",
        approvals[0]?.callId,
        "__sypi_generate_content_file_loop_round_3__",
      ]),
    );

    const invalidAdmission = await admit(
      "generate-content-invalid-batch",
      "reject the whole invalid batch before effects",
      "session-generate-content-invalid",
    );
    const invalidFetcher: typeof fetch = async () =>
      streamedResponse([
        candidateEvent([
          {
            functionCall: {
              id: "invalid-edit-id",
              name: "edit",
              args: {
                path: "allowed/notes.txt",
                expectedRevision: revision("after\n"),
                replacement: "must not be written\n",
              },
            },
          },
          {
            functionCall: {
              id: "invalid-unsupported-id",
              name: "remove",
              args: { path: "allowed/notes.txt" },
            },
          },
        ]),
      ]);
    const approvalsBeforeInvalidBatch = approvals.length;
    const invalidResult = await runAdmittedGenerateContentFileLoop({
      admitted: invalidAdmission,
      selection: { accountId: "invalid-account", apiKey: "invalid-test-key", model: "gemini-test" },
      journal,
      maxModelRequests: 2,
      maxOutputTokens: 64,
      fetcher: invalidFetcher,
    });
    expect(invalidResult).toMatchObject({
      status: "invalid-tool-batch",
      reason: "unsupported-tool",
    });
    expect(invalidResult.toolResults).toEqual([]);
    expect(approvals).toHaveLength(approvalsBeforeInvalidBatch);
    expect(readFileSync(file, "utf8")).toBe("after\n");
    expect(
      (await journal.readSubmission(invalidAdmission.admission.scope))?.effects.map(
        ({ effectId }) => effectId,
      ),
    ).toEqual(["__sypi_generate_content_file_loop_round_1__"]);

    const unknownAdmission = await admit(
      "generate-content-unknown",
      "suspend an uncertain provider delivery",
      "session-generate-content-unknown",
    );
    let unknownRequests = 0;
    const unknownInput = {
      admitted: unknownAdmission,
      selection: { accountId: "unknown-account", apiKey: "unknown-test-key", model: "gemini-test" },
      journal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      fetcher: async () => {
        unknownRequests++;
        throw new Error("synthetic GenerateContent delivery outcome is unknown");
      },
    };
    const unknownPromise = runAdmittedGenerateContentFileLoop(unknownInput);
    outstanding.push(unknownPromise);
    expect(runAdmittedGenerateContentFileLoop(unknownInput)).toBe(unknownPromise);
    await expect(unknownPromise).resolves.toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    expect(unknownRequests).toBe(1);
    expect((await journal.readSubmission(unknownAdmission.admission.scope))?.effects).toMatchObject(
      [
        {
          effectId: "__sypi_generate_content_file_loop_round_1__",
          outcome: null,
          recovery: "outcome-unknown",
        },
      ],
    );
    const afterUnknownAdmission = await admit(
      "generate-content-after-unknown",
      "do not overtake an unknown provider result",
      "session-generate-content-unknown",
    );
    let suppressedRequests = 0;
    const suppressed = await runAdmittedGenerateContentFileLoop({
      admitted: afterUnknownAdmission,
      selection: { accountId: "control-account", apiKey: "control-test-key", model: "gemini-test" },
      journal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      fetcher: async () => {
        suppressedRequests++;
        throw new Error("suspended session must not request another result");
      },
    });
    expect(suppressed).toMatchObject({
      status: "reconciliation-required",
      reason: "session-suspended",
    });
    expect(suppressedRequests).toBe(0);
  } finally {
    releaseFirst?.();
    await Promise.allSettled(outstanding);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("stopped Generate Content text remains canonical without settling unknown effects", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-stopped-generate-content-text-"));
  let journal: OpenJournal | undefined;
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
    const submitted = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-stopped-generate-content" },
        clientId: "client-generate-content",
        execution,
      },
    })(submitFrame("generate-content-stopped-text", "keep stopped provider text"));
    expect(submissionStatus(submitted.response)).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("GenerateContent stop test did not retain its admission");

    const selection = {
      accountId: "stopped-generate-content-account",
      apiKey: "stopped-generate-content-key",
      model: "gemini-test",
    };
    const stop = new AbortController();
    let requests = 0;
    const input = {
      admitted,
      selection,
      journal: monitoredJournal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      signal: stop.signal,
      onProgress: (text: string) => {
        if (text === "Stopped Generate Content text.") stop.abort();
      },
      fetcher: async (): Promise<Response> => {
        requests++;
        return interruptedGenerateContentResponse(stop.signal);
      },
    };
    const turnPromise = runAdmittedGenerateContentFileLoop(input);
    expect(runAdmittedGenerateContentFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      toolResults: [],
      responses: [{ status: "unknown", candidates: [{ text: "Stopped Generate Content text." }] }],
    });
    expect(requests).toBe(1);

    const submissionScope = admitted.admission.scope;
    const receipt = await openedJournal.readSubmission(submissionScope);
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({
      effectId: "__sypi_generate_content_file_loop_round_1__",
      outcome: null,
      recovery: "outcome-unknown",
    });
    const conversationScope = {
      ...submissionScope,
      profileId: admitted.admission.profileId,
    };
    const firstCut = await openedJournal.conversation.readRequestCut(
      conversationScope,
      "__sypi_generate_content_file_loop_round_1__",
    );
    if (!firstCut) throw new Error("GenerateContent request did not capture its canonical history");
    expect(await openedJournal.conversation.readLatestAssistantText(conversationScope)).toBe(
      "Stopped Generate Content text.",
    );
    await expect(
      openedJournal.conversation.captureRequestCut({
        ...conversationScope,
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        requestId: "__sypi_generate_content_file_loop_round_2__",
      }),
    ).rejects.toThrow("conversation request cut cannot include an unknown effect outcome");
    expect(persistedAssistantRecord).toMatchObject({
      kind: "assistant-message",
      profileId: admitted.admission.profileId,
      content: { text: "Stopped Generate Content text." },
      provider: {
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        opaque: {
          role: "model",
          parts: [{ text: "Stopped Generate Content text." }],
        },
      },
    });
    expect(persistedAssistantRecord?.provider?.opaque).toEqual({
      role: "model",
      parts: [{ text: "Stopped Generate Content text." }],
    });
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
