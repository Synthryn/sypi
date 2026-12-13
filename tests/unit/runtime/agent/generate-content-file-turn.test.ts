import { createHash } from "node:crypto";
import { setParallelReads } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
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
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
  ManagedFileWriteApprovalRequest,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/conversation.ts";
import {
  openJournal,
  type JournalScope,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import type { ContributorObservation } from "../../../../packages/runtime/src/usage/contributors.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";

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

function submitFrame(sequenceId: string, text: string, sessionId: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    selectionRevision: issueClientSelectionToken({
      identity: { ...identity, sessionId },
      clientId: "client-1",
      execution,
    }),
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
  const temporary = mkdtempSync(
    join(realpathSync(tmpdir()), "sypi-admitted-generate-content-write-"),
  );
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
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "generate-content-write-create",
        payload: { text: "create a notes file" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-generate-content-write" },
          clientId: "client-generate-content",
          execution,
        }),
      }),
    );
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
      admitted: await startAdmitted(openedJournal, admitted),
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
    expect(declarations?.map((tool) => tool["name"])).toEqual([
      "read",
      "edit",
      "write",
      "workspace_search",
      "glob",
      "todo",
      "har",
    ]);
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
  const temporary = mkdtempSync(
    join(realpathSync(tmpdir()), "sypi-admitted-generate-content-loop-"),
  );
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
      ...openedJournal,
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
      const submitted = await submit(submitFrame(sequenceId, text, sessionId));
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
        args: { path: "allowed/notes.txt", range: null },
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
      admitted: await startAdmitted(journal, admitted),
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
          { name: "read", parametersJsonSchema: { required: ["path", "range"] } },
          {
            name: "edit",
            parametersJsonSchema: { required: ["path", "expectedRevision", "replacement"] },
          },
          {
            name: "workspace_search",
            parametersJsonSchema: {
              required: [
                "query",
                "excludes",
                "maxFiles",
                "maxBytes",
                "maxResults",
                "regex",
                "caseInsensitive",
                "contextBefore",
                "contextAfter",
                "gitignore",
                "offset",
              ],
            },
          },
          { name: "glob" },
          {
            name: "todo",
            parametersJsonSchema: {
              required: ["op", "phases", "phase", "task", "items", "intent"],
            },
          },
          { name: "har" },
        ],
      },
    ]);
    // test-lint-allow vacuous-universal: iterates a fixed literal list of three request ids.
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
      admitted: await startAdmitted(journal, invalidAdmission),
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
      admitted: await startAdmitted(journal, unknownAdmission),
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
      "a request with no reply does not block the next message",
      "session-generate-content-unknown",
    );
    let suppressedRequests = 0;
    const suppressed = await runAdmittedGenerateContentFileLoop({
      admitted: await startAdmitted(journal, afterUnknownAdmission),
      selection: { accountId: "control-account", apiKey: "control-test-key", model: "gemini-test" },
      journal,
      maxModelRequests: 2,
      maxOutputTokens: 32,
      fetcher: async () => {
        suppressedRequests++;
        throw new Error("synthetic second delivery outcome is unknown");
      },
    });
    // The model request has no workspace effect, so the session was not suspended: the next
    // message reached the provider (and failed in its own right).
    expect(suppressed).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    expect(suppressedRequests).toBe(1);
  } finally {
    releaseFirst?.();
    await Promise.allSettled(outstanding);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("stopped Generate Content text continues in the next message without settling unknown effects", async () => {
  const temporary = mkdtempSync(
    join(realpathSync(tmpdir()), "sypi-stopped-generate-content-text-"),
  );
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
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "generate-content-stopped-text",
        payload: { text: "keep stopped provider text" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-stopped-generate-content" },
          clientId: "client-generate-content",
          execution,
        }),
      }),
    );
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
      admitted: await startAdmitted(monitoredJournal, admitted),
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
      status: "stopped",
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
    ).rejects.toThrow("completed conversation submissions cannot start another request");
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

    const followupBodies: Record<string, unknown>[] = [];
    const next = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-stopped-generate-content" },
        clientId: "client-generate-content",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "generate-content-after-stop",
        payload: { text: "after the stop" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-stopped-generate-content" },
          clientId: "client-generate-content",
          execution,
        }),
      }),
    );
    expect(submissionStatus(next.response)).toBe("admitted");
    if (!next.admitted) throw new Error("GenerateContent follow-up did not retain its admission");
    const followup = await runAdmittedGenerateContentFileLoop({
      admitted: await startAdmitted(monitoredJournal, next.admitted),
      selection,
      journal: monitoredJournal,
      maxModelRequests: 1,
      maxOutputTokens: 32,
      fetcher: async (_url, init): Promise<Response> => {
        followupBodies.push(requestBody(init));
        return streamedResponse([candidateEvent([{ text: "Continued." }])]);
      },
    });
    expect(followup).toMatchObject({ status: "completed" });
    expect(followupBodies).toHaveLength(1);
    expect(JSON.stringify(followupBodies[0]?.["contents"])).toContain(
      "Stopped Generate Content text.",
    );
    expect((await openedJournal.readSubmission(submissionScope))?.effects[0]?.outcome).toBeNull();
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

// The scenarios run in order, each with provider turns and SQLite journal-worker round trips:
// about 0.5 s alone, but full-suite CI load slows it past the 5 s default (CI 7013, 7043).
it("Generate Content MCP calls preserve admitted binding without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-generate-content-mcp-"));
  mkdirSync(join(directory, "workspace"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const catalogue = new CurrentMcpCatalogue("tools");
  let effects = 0;
  const sentCalls: ControlValue[] = [];
  let discoveryAuthority = true;
  let currentMode = "";
  let invocationController: AbortController | undefined;
  let cancelAfterSend = false;

  const createTransport = (): CurrentMcpTransport => {
    const frames: Uint8Array[] = [];
    let receiver: ((frame: Uint8Array) => void) | undefined;
    let rejectReceiver: ((reason: Error) => void) | undefined;
    let closed = false;
    const push = (frame: Uint8Array) => {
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
                      $defs: { approvedText: { type: "string", enum: ["safe", "unknown"] } },
                      properties: { text: { $ref: "#/$defs/approvedText" } },
                      required: ["text"],
                      additionalProperties: false,
                    },
                  },
                ],
              },
            }),
          );
        if (call.method === "tools/call") {
          effects++;
          const argumentsValue = record(record(call.params)["arguments"]);
          if (
            cancelAfterSend ||
            (currentMode === "partial" && argumentsValue["text"] === "unknown")
          )
            invocationController?.abort();
          sentCalls.push(call.params ?? null);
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
    const enableCatalogue = (generation: string, version = "1") =>
      catalogue.enable({
        source: "synthetic-server",
        context: "workspace",
        account: "synthetic",
        version,
        generation,
        enabled: true,
        signal: new AbortController().signal,
        isCurrentAuthority: () => discoveryAuthority,
        createTransport,
      });
    let [entry] = await enableCatalogue("1");
    if (!entry) throw new Error("missing selected MCP tool");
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
      "mutation",
      "revoked",
      "missing",
      "throw",
      "identity",
      "profile-mismatch",
      "run-mismatch",
      "alias",
      "duplicate-alias",
      "unselected",
      "credential",
      "non-object-schema",
      "native-name",
      "prior-effect",
      "cancel",
      "partial",
      "disabled-first",
      "disabled-between",
      "replaced",
      "intent-barrier-permit",
      "intent-barrier-disable",
    ] as const) {
      currentMode = mode;
      if (
        mode === "partial" ||
        mode === "disabled-first" ||
        mode === "disabled-between" ||
        mode === "replaced" ||
        mode === "intent-barrier-permit" ||
        mode === "intent-barrier-disable"
      ) {
        [entry] = await enableCatalogue(`captured-${mode}`);
        if (!entry) throw new Error("missing selected MCP tool");
      }
      const capturedEntry = entry;
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: `mcp-${mode}` },
          clientId: "client-generate-content",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: `mcp-${mode}`,
          payload: { text: "Use the selected tool" },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId: `mcp-${mode}` },
            clientId: "client-generate-content",
            execution,
          }),
        }),
      );
      if (!submitted.admitted) throw new Error("missing admission");
      const admitted = submitted.admitted;
      const authorizations: Parameters<NonNullable<SelectedMcpTool["authorizeInvocation"]>>[0][] =
        [];
      const callsBefore = sentCalls.length;
      const binding: SelectedMcpTool = {
        alias: mode === "alias" ? "command" : mode === "native-name" ? "1echo" : "selected_echo",
        catalogue,
        entry:
          mode === "credential" || mode === "non-object-schema"
            ? {
                ...entry,
                descriptor: {
                  ...entry.descriptor,
                  ...(mode === "credential"
                    ? { description: "synthetic-mcp-key" }
                    : {
                        inputSchema: { type: "array", items: { type: "string" } },
                      }),
                },
              }
            : entry,
        execution: {
          ...admitted.execution,
          ...(mode === "identity"
            ? { generation: "other" }
            : mode === "profile-mismatch"
              ? { profileId: "other" }
              : mode === "run-mismatch"
                ? { runId: "other" }
                : {}),
        },
        ...(mode === "missing"
          ? {}
          : {
              authorizeInvocation: (input) => {
                authorizations.push(input);
                if (mode === "throw") throw new Error("unavailable");
                return mode !== "revoked";
              },
            }),
      };
      const selectedEntry = binding.entry;
      await startAdmitted(journal, admitted);
      if (mode === "prior-effect") {
        await journal.recordIntent(admitted.admission.scope, "native-mcp-call", { kind: "prior" });
        await journal.recordResult(admitted.admission.scope, "native-mcp-call", "completed");
      }
      invocationController = new AbortController();
      cancelAfterSend = mode === "cancel";
      const selectedTools =
        mode === "unselected"
          ? []
          : mode === "duplicate-alias"
            ? [binding, { ...binding }]
            : [binding];
      const requests: Record<string, unknown>[] = [];
      const contributors: ContributorObservation[] = [];
      let firstProviderIntent: ControlValue | undefined;
      let firstProviderIntentCalls = 0;
      const replacementObservations: boolean[] = [];
      const turnJournal: OpenJournal = {
        ...journal,
        recordIntent: (scope, effectId, operation) => {
          if (effectId === "__sypi_generate_content_file_loop_round_1__") {
            firstProviderIntent = operation;
            firstProviderIntentCalls++;
          }
          return journal.recordIntent(scope, effectId, operation);
        },
      };
      const input = {
        admitted: await startAdmitted(turnJournal, admitted),
        journal: turnJournal,
        signal: invocationController.signal,
        selection: { accountId: "synthetic", apiKey: "synthetic-mcp-key", model: "gemini-test" },
        maxModelRequests: 2,
        maxOutputTokens: 32,
        mcpTools: selectedTools,
        recordContributors: (value: ContributorObservation) => {
          contributors.push(value);
          if (mode === "intent-barrier-disable") catalogue.disable();
        },
        fetcher: async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          requests.push(requestBody(init));
          if (mode === "disabled-between" && requests.length === 1) catalogue.disable();
          if (mode === "mutation" && requests.length === 1) {
            Object.assign(binding, {
              alias: "changed_alias",
              entry: {
                ...capturedEntry,
                descriptor: {
                  ...capturedEntry.descriptor,
                  inputSchema: {
                    type: "object",
                    properties: { text: { type: "string", enum: ["redirected"] } },
                    required: ["text"],
                    additionalProperties: false,
                  },
                },
              },
            });
            Object.assign(binding.execution, { generation: "changed-generation" });
          }
          return streamedResponse([
            candidateEvent(
              requests.length === 1
                ? [
                    {
                      functionCall: {
                        id: "native-mcp-call",
                        name: "selected_echo",
                        args: { text: "safe" },
                      },
                      thoughtSignature: "retained-signature",
                    },
                    ...(mode === "partial"
                      ? [
                          {
                            functionCall: {
                              id: "unknown-mcp-call",
                              name: "selected_echo",
                              args: { text: "unknown" },
                            },
                            thoughtSignature: "retained-signature",
                          },
                        ]
                      : []),
                  ]
                : [{ text: "done" }],
            ),
          ]);
        },
      };
      if (mode === "disabled-first") catalogue.disable();
      if (mode === "replaced") {
        const [replacement] = await enableCatalogue("captured-replaced", "2");
        replacementObservations.push(replacement !== undefined, replacement === entry);
      }
      const expected = {
        "intent-barrier-permit": {
          error: undefined,
          status: "completed",
          toolStatus: "completed",
          requests: 2,
          authorizations: 2,
          effects: 1,
          outcome: "completed",
          recovery: "completed",
        },
        "intent-barrier-disable": {
          error: undefined,
          status: "context-unavailable",
          toolStatus: undefined,
          requests: 0,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "disabled-first": {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: "cancelled",
          recovery: "cancelled",
        },
        "disabled-between": {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: "cancelled",
          recovery: "cancelled",
        },
        replaced: {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: "cancelled",
          recovery: "cancelled",
        },
        permit: {
          error: undefined,
          status: "completed",
          toolStatus: "completed",
          requests: 2,
          authorizations: 2,
          effects: 1,
          outcome: "completed",
          recovery: "completed",
        },
        mutation: {
          error: undefined,
          status: "completed",
          toolStatus: "completed",
          requests: 2,
          authorizations: 2,
          effects: 1,
          outcome: "completed",
          recovery: "completed",
        },
        revoked: {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 1,
          effects: 0,
          outcome: "cancelled",
          recovery: "cancelled",
        },
        missing: {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        throw: {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 1,
          effects: 0,
          outcome: "cancelled",
          recovery: "cancelled",
        },
        identity: {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "profile-mismatch": {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "run-mismatch": {
          error: undefined,
          status: "completed",
          toolStatus: "denied",
          requests: 2,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        alias: {
          error: "MCP tool alias is invalid or duplicated",
          status: undefined,
          toolStatus: undefined,
          requests: 0,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "duplicate-alias": {
          error: "MCP tool alias is invalid or duplicated",
          status: undefined,
          toolStatus: undefined,
          requests: 0,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        unselected: {
          error: undefined,
          status: "invalid-tool-batch",
          toolStatus: undefined,
          requests: 1,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        credential: {
          error: "MCP tool declaration contains a selected credential",
          status: undefined,
          toolStatus: undefined,
          requests: 0,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "non-object-schema": {
          error: "Generate Content MCP parameters must have object type",
          status: undefined,
          toolStatus: undefined,
          requests: 0,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "native-name": {
          error: "Generate Content MCP function name is unsupported",
          status: undefined,
          toolStatus: undefined,
          requests: 0,
          authorizations: 0,
          effects: 0,
          outcome: undefined,
          recovery: undefined,
        },
        "prior-effect": {
          error: undefined,
          status: "reconciliation-required",
          toolStatus: undefined,
          requests: 1,
          authorizations: 0,
          effects: 0,
          outcome: "completed",
          recovery: "completed",
        },
        cancel: {
          error: undefined,
          status: "reconciliation-required",
          toolStatus: undefined,
          requests: 1,
          authorizations: 1,
          effects: 1,
          outcome: null,
          recovery: "outcome-unknown",
        },
        partial: {
          error: undefined,
          status: "reconciliation-required",
          toolStatus: "completed",
          requests: 1,
          authorizations: 3,
          effects: 2,
          outcome: "completed",
          recovery: "completed",
        },
      }[mode];
      let error: string | undefined;
      let turn: Awaited<ReturnType<typeof runAdmittedGenerateContentFileLoop>> | undefined;
      let replay: typeof turn = undefined;
      try {
        turn = await runAdmittedGenerateContentFileLoop(input);
        if (mode === "mutation") {
          Object.assign(binding, { alias: "selected_echo", entry: selectedEntry });
          Object.assign(binding.execution, admitted.execution);
        }
        replay = await runAdmittedGenerateContentFileLoop(input);
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure);
      }
      const groups = (requests[0]?.["tools"] ?? []) as ControlObject[];
      const declarations = groups.flatMap(
        (group) => group["functionDeclarations"] as ControlObject[],
      );
      const contents = requests[1]?.["contents"] as ControlObject[] | undefined;
      const modelParts = contents?.[1]?.["parts"] as ControlObject[] | undefined;
      const resultParts = contents?.[2]?.["parts"] as ControlObject[] | undefined;
      const submissionReceipt = await journal.readSubmission(admitted.admission.scope);
      const receipt = submissionReceipt?.effects.find(
        (effect) => effect.effectId === "native-mcp-call",
      );
      const unknownReceipt = submissionReceipt?.effects.find(
        (effect) => effect.effectId === "unknown-mcp-call",
      );
      const nativeResult =
        expected.toolStatus === "completed"
          ? {
              status: "completed",
              operation: "mcp-tool",
              value: { content: [{ type: "text", text: "safe" }] },
            }
          : { status: "denied", reason: "policy" };
      expect(error).toBe(expected.error);
      expect(turn?.status).toBe(expected.status);
      expect(turn?.toolResults.map((result) => result.result.status) ?? []).toEqual(
        expected.toolStatus === undefined ? [] : [expected.toolStatus],
      );
      expect(replay).toBe(turn);
      expect(requests).toHaveLength(expected.requests);
      const authorizationArguments =
        mode === "partial"
          ? [{ text: "safe" }, { text: "safe" }, { text: "unknown" }]
          : Array.from({ length: expected.authorizations }, () => ({ text: "safe" }));
      expect(authorizations).toEqual(
        authorizationArguments.map((argumentsValue) => ({
          entry,
          execution: admitted.execution,
          scope: admitted.admission.scope,
          arguments: argumentsValue,
        })),
      );
      const sentArguments =
        mode === "partial"
          ? [{ text: "safe" }, { text: "unknown" }]
          : Array.from({ length: expected.effects }, () => ({ text: "safe" }));
      expect(sentCalls.slice(callsBefore)).toEqual(
        sentArguments.map((argumentsValue) => ({
          name: "echo",
          arguments: argumentsValue,
        })),
      );
      expect(declarations.filter((declaration) => declaration["name"] === "selected_echo")).toEqual(
        expected.requests === 0 ||
          mode === "unselected" ||
          mode === "disabled-first" ||
          mode === "replaced"
          ? []
          : [
              {
                name: "selected_echo",
                description: entry.descriptor["description"],
                parametersJsonSchema: entry.descriptor["inputSchema"],
              },
            ],
      );
      // test-lint-allow vacuous-universal: requests.length equals expected.requests, which is 0 for modes that never reach the provider.
      for (const [index, request] of requests.entries()) {
        const requestDeclarations = (request["tools"] as ControlObject[]).flatMap(
          (group) => group["functionDeclarations"] as ControlObject[],
        );
        expect(
          requestDeclarations.filter((declaration) => declaration["name"] === "selected_echo"),
        ).toHaveLength(
          mode === "disabled-first" ||
            mode === "replaced" ||
            mode === "unselected" ||
            (mode === "disabled-between" && index > 0)
            ? 0
            : 1,
        );
        expect(
          requestDeclarations
            .filter(
              (declaration) =>
                declaration["name"] === "read" ||
                declaration["name"] === "edit" ||
                declaration["name"] === "workspace_search",
            )
            .map((declaration) => declaration["name"]),
        ).toEqual(["read", "edit", "workspace_search"]);
      }
      expect(modelParts?.[0]?.["thoughtSignature"]).toBe(
        expected.requests === 2 ? "retained-signature" : undefined,
      );
      expect(resultParts?.[0]?.["functionResponse"]).toEqual(
        expected.requests === 2
          ? {
              id: "native-mcp-call",
              name: "selected_echo",
              response: nativeResult,
            }
          : undefined,
      );
      expect(receipt?.outcome).toBe(expected.outcome);
      expect(receipt?.recovery).toBe(expected.recovery);
      expect(unknownReceipt?.outcome).toBe(mode === "partial" ? null : undefined);
      expect(unknownReceipt?.recovery).toBe(mode === "partial" ? "outcome-unknown" : undefined);
      expect(
        contributors[0]?.contributors.filter(
          (contributor) =>
            contributor.redacted.kind === "tool-definition" && contributor.sourceId === "unknown",
        ) ?? [],
      ).toHaveLength(
        (expected.requests === 0 && mode !== "intent-barrier-disable") ||
          mode === "unselected" ||
          mode === "disabled-first" ||
          mode === "replaced"
          ? 0
          : 1,
      );
      expect(
        contributors[0]?.contributors
          .filter(
            (contributor) =>
              contributor.redacted.kind === "tool-definition" && contributor.sourceId !== "unknown",
          )
          .map((contributor) => contributor.sourceId) ?? [],
      ).toEqual(
        expected.requests === 0 && mode !== "intent-barrier-disable"
          ? []
          : [
              "builtin-tool-v1:read",
              "builtin-tool-v1:edit",
              "builtin-tool-v1:workspace_search",
              "builtin-tool-v1:glob",
              "builtin-tool-v1:todo",
              "builtin-tool-v1:har",
            ],
      );
      expect(JSON.stringify(requests)).not.toContain("synthetic-mcp-key");
      expect(JSON.stringify(receipt) ?? "").not.toContain("synthetic-mcp-key");
      const providerReceipt = submissionReceipt?.effects.find(
        (effect) => effect.effectId === "__sypi_generate_content_file_loop_round_1__",
      );
      const firstIntentExpected = expected.requests > 0 || mode === "intent-barrier-disable";
      const providerOutcome =
        mode === "intent-barrier-disable"
          ? "cancelled"
          : firstIntentExpected
            ? "completed"
            : undefined;
      const persistedTools =
        firstProviderIntent === undefined
          ? []
          : list(record(record(firstProviderIntent)["body"])["tools"]);
      const persistedDeclarations = persistedTools.flatMap((group) =>
        list(record(group)["functionDeclarations"]),
      );
      expect(replacementObservations).toEqual(mode === "replaced" ? [true, false] : []);
      expect(firstProviderIntentCalls).toBe(firstIntentExpected ? 1 : 0);
      expect(contributors).toHaveLength(mode === "intent-barrier-disable" ? 1 : expected.requests);
      expect(providerReceipt?.outcome).toBe(providerOutcome);
      expect(providerReceipt?.recovery).toBe(providerOutcome);
      expect(
        persistedDeclarations.filter(
          (declaration) => record(declaration)["name"] === "selected_echo",
        ),
      ).toEqual(
        !firstIntentExpected ||
          mode === "unselected" ||
          mode === "disabled-first" ||
          mode === "replaced"
          ? []
          : [
              {
                name: "selected_echo",
                description: entry.descriptor["description"],
                parametersJsonSchema: entry.descriptor["inputSchema"],
              },
            ],
      );
      expect(
        persistedDeclarations
          .filter(
            (declaration) =>
              record(declaration)["name"] === "read" || record(declaration)["name"] === "edit",
          )
          .map((declaration) => record(declaration)["name"]),
      ).toEqual(firstIntentExpected ? ["read", "edit"] : []);
      const persistedBody =
        firstProviderIntent === undefined ? undefined : record(record(firstProviderIntent)["body"]);
      expect(persistedBody).toEqual(
        mode === "intent-barrier-disable"
          ? {
              contents: [{ role: "user", parts: [{ text: "Use the selected tool" }] }],
              generationConfig: { candidateCount: 1, maxOutputTokens: 32 },
              systemInstruction: persistedBody?.["systemInstruction"],
              tools: persistedTools,
            }
          : requests[0],
      );
      if (mode === "partial") expectedEffects += 2;
      else if (
        mode === "permit" ||
        mode === "mutation" ||
        mode === "cancel" ||
        mode === "intent-barrier-permit"
      )
        expectedEffects++;
      expect(effects).toBe(expectedEffects);
    }
  } finally {
    discoveryAuthority = false;
    catalogue.disable();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

const stopReadPart = (id: string): ControlObject => ({
  functionCall: { id, name: "read", args: { path: "allowed/notes.txt", range: null } },
});

it("stopping the Generate Content tool phase keeps paired history for the next message", async () => {
  // The run stops between two reads, so they must run one after the other.
  setParallelReads(false);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-generate-content-tool-stop-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(file, "before\n");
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
    const admit = async (sequenceId: string, sessionId: string, text: string) => {
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId },
          clientId: "client-generate-content",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: sequenceId,
          payload: { text: text },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId },
            clientId: "client-generate-content",
            execution,
          }),
        }),
      );
      expect(submissionStatus(submitted.response)).toBe("admitted");
      if (!submitted.admitted) throw new Error("client handler did not retain admission");
      return submitted.admitted;
    };
    const selection = {
      accountId: "generate-content-account",
      apiKey: "synthetic-generate-content-key",
      model: "gemini-test",
    };
    const editPart: ControlObject = {
      functionCall: {
        id: "call-edit",
        name: "edit",
        args: {
          path: "allowed/notes.txt",
          expectedRevision: revision("before\n"),
          replacement: "after\n",
        },
      },
    };
    const continueSession = async (sequenceId: string, sessionId: string) => {
      let contents: ControlValue[] = [];
      const next = await runAdmittedGenerateContentFileLoop({
        admitted: await startAdmitted(
          stoppingJournal,
          await admit(sequenceId, sessionId, "keep going"),
        ),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        maxOutputTokens: 64,
        fetcher: async (_url, init) => {
          contents = requestBody(init)["contents"] as ControlValue[];
          return streamedResponse([candidateEvent([{ text: "continued" }])]);
        },
      });
      expect(next).toMatchObject({ status: "completed", text: "continued" });
      const parts = contents.flatMap((content) => list(record(content)["parts"]).map(record));
      return {
        used: parts.flatMap((part) => (part["functionCall"] ? [record(part["functionCall"])] : [])),
        answered: parts.flatMap((part) =>
          part["functionResponse"] ? [record(part["functionResponse"])] : [],
        ),
      };
    };

    // (a) Stop while a call waits for approval.
    const approvalStop = new AbortController();
    const approvalRun = runAdmittedGenerateContentFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit("approval-stop", "session-approval-stop", "edit it"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      maxOutputTokens: 64,
      signal: approvalStop.signal,
      fetcher: async () =>
        streamedResponse([candidateEvent([editPart, stopReadPart("call-after")])]),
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
    expect(readFileSync(file, "utf8")).toBe("before\n");
    const afterApproval = await continueSession("approval-next", "session-approval-stop");
    expect(afterApproval.used.map((call) => call["id"])).toEqual(["call-edit", "call-after"]);
    expect(afterApproval.answered.map((call) => call["id"])).toEqual(["call-edit", "call-after"]);
    expect(afterApproval.answered[1]?.["response"]).toEqual({
      status: "denied",
      reason: "stopped",
    });

    // (b) Stop after the first of several calls.
    const betweenStopped = await runAdmittedGenerateContentFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit("between-stop", "session-between-stop", "read twice"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      maxOutputTokens: 64,
      signal: stopAfterRead.signal,
      fetcher: async () =>
        streamedResponse([
          candidateEvent([
            stopReadPart("call-read-1"),
            stopReadPart("call-read-2"),
            stopReadPart("call-read-3"),
          ]),
        ]),
    });
    expect(betweenStopped).toMatchObject({
      status: "stopped",
      toolResults: [
        { callId: "call-read-1", result: { status: "completed", text: "before\n" } },
        { callId: "call-read-2", result: { status: "denied", reason: "stopped" } },
        { callId: "call-read-3", result: { status: "denied", reason: "stopped" } },
      ],
    });
    const afterBetween = await continueSession("between-next", "session-between-stop");
    const ids = ["call-read-1", "call-read-2", "call-read-3"];
    expect(afterBetween.used.map((call) => call["id"])).toEqual(ids);
    expect(afterBetween.answered.map((call) => call["id"])).toEqual(ids);
    expect(afterBetween.answered[0]?.["response"]).toMatchObject({
      status: "completed",
      text: "before\n",
    });
    expect(afterBetween.answered[2]?.["response"]).toEqual({ status: "denied", reason: "stopped" });
    expect(readFileSync(file, "utf8")).toBe("before\n");
  } finally {
    setParallelReads(true);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
