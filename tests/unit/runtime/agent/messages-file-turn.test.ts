import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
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
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import type { ContributorObservation } from "../../../../packages/runtime/src/usage/contributors.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/conversation.ts";
import {
  openJournal,
  type Journal,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import {
  executeFileToolBatch,
  setParallelReads,
} from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import {
  LOOP_REQUEST_PREFIX,
  runAdmittedMessagesFileLoop,
} from "../../../../packages/runtime/src/agent/messages-file-turn.ts";

// Every MCP call asks for progress under a fresh token.
const anyMeta: unknown = expect.any(Object);

const identity = { runtimeId: "runtime-messages", historyId: "history-messages" };
const execution: ExecutionIdentity = {
  profileId: "profile-messages",
  runId: "run-messages",
  generation: "generation-messages",
  configRevision: "revision-messages",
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
    displayName: "Messages Profile",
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

function isControlObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function submissionStatus(response: Uint8Array | undefined): string {
  if (!response) throw new Error("client submit handler omitted its response");
  const envelope = parseRpcEnvelope(response);
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error("client submit did not return a successful response");
  }
  if (!isControlObject(envelope.result)) throw new Error("client submit status was malformed");
  const status = envelope.result["status"];
  if (typeof status !== "string") throw new Error("client submit status was missing");
  return status;
}

/** The parsed request body, with the trailing per-request context dropped from its history. */
function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  const body = JSON.parse(init.body) as Record<string, unknown>;
  return { ...body, messages: withoutRequestContext(body["messages"]) };
}

function revision(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function syntheticMessagesResponse(
  responseId: string,
  content: readonly ControlObject[],
): Response {
  const hasToolUse = content.some((block) => block["type"] === "tool_use");
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: responseId,
        model: "messages-model",
        role: "assistant",
        content: [],
        usage: { input_tokens: 13 },
      },
    },
    ...content.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: hasToolUse ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 9 },
    },
    { type: "message_stop" },
  ];
  const body = events
    .map((value) => {
      const type = value["type"];
      if (typeof type !== "string") throw new Error("synthetic event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function interruptedMessagesResponse(signal: AbortSignal): Response {
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: "message-stopped",
        model: "messages-model",
        role: "assistant",
        content: [],
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Stopped Messages text." },
    },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: thinkingBlock("private-reasoning") },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: toolUse("unfinished-call", "command", {}),
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '{"executable":"' },
    },
  ];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
        once: true,
      });
      controller.enqueue(
        new TextEncoder().encode(
          events
            .map((value) => {
              const type = value["type"];
              if (typeof type !== "string")
                throw new Error("Messages fixture event type must be a string");
              return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
            })
            .join(""),
        ),
      );
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function thinkingBlock(signature: string): ControlObject {
  return {
    type: "thinking",
    thinking: "opaque provider reasoning",
    signature,
    provider_extension: { opaque: ["preserve", 23] },
  };
}

function toolUse(id: string, name: string, input: ControlObject): ControlObject {
  return {
    type: "tool_use",
    id,
    name,
    input,
    provider_extension: { keep: true },
  };
}

function record(value: ControlValue | undefined): Record<string, unknown> {
  if (!isControlObject(value)) throw new Error("provider message was not an object");
  return value;
}

it("read-only admission hides effects and denies attempted edits and commands while permitting reads", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-read-only-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "note.txt"), "original\n");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  let effects = 0;
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "all-files", directory: ".", operations: ["read", "edit", "write"] }],
      },
      owner: {
        requestEdit: async () => {
          effects++;
          return { approvalId: "edit" };
        },
        requestWrite: async (request) => {
          effects++;
          return { approvalId: "write", approvalBinding: request.approvalBinding };
        },
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    const trusted = {
      identity: { ...identity, sessionId: "read-only" },
      clientId: "client",
      execution,
    };
    const submission = await createClientSubmitHandler({ runtime, trusted })(
      encodeRpcRequest("client.session.submit", "read-only", {
        sequenceId: "read-only",
        selectionRevision: issueClientSelectionToken(trusted),
        payload: { text: "Review note.txt", admission: "read-only" },
      }),
    );
    expect(submissionStatus(submission.response)).toBe("admitted");
    if (!submission.admitted) throw new Error("Missing admission");
    const admitted = await startAdmitted(journal, submission.admitted);
    let round = 0;
    const turn = await runAdmittedMessagesFileLoop({
      admitted,
      journal,
      selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
      maxModelRequests: 2,
      maxOutputTokens: 64,
      commandExecutor: {
        execute: async () => {
          effects++;
          return { status: "denied", reason: "policy" };
        },
      },
      fetcher: async (_url, init) => {
        const body = requestBody(init);
        expect((body["tools"] as { name: string }[]).map((tool) => tool.name)).toEqual([
          "read",
          "workspace_search",
          "glob",
        ]);
        return ++round === 1
          ? syntheticMessagesResponse("read-only-read", [
              toolUse("read-control", "read", { path: "note.txt", range: null }),
            ])
          : syntheticMessagesResponse("read-only-done", [{ type: "text", text: "Reviewed" }]);
      },
    });
    expect(turn, JSON.stringify({ turn, round, skills: admitted.skillInstructions })).toMatchObject(
      {
        status: "completed",
        toolResults: [
          {
            callId: "read-control",
            result: { status: "completed", operation: "read", text: "original\n" },
          },
        ],
      },
    );
    const denied = await executeFileToolBatch(
      admitted,
      [
        {
          kind: "edit",
          callId: "edit-attempt",
          path: "note.txt",
          expectedRevision: revision("original\n"),
          replacement: "changed\n",
        },
        {
          kind: "command",
          callId: "command-attempt",
          executable: "/bin/sh",
          argv: ["-c", "exit 1"],
          cwd: ".",
          why: "attempt",
        },
      ],
      undefined,
      {
        execute: async () => {
          effects++;
          return { status: "denied", reason: "policy" };
        },
      },
    );
    expect(denied).toMatchObject({
      status: "completed",
      toolResults: [
        { callId: "edit-attempt", result: { status: "denied", reason: "policy" } },
        { callId: "command-attempt", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(effects).toBe(0);
    expect(readFileSync(join(workspace, "note.txt"), "utf8")).toBe("original\n");
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
it("admitted Messages writes use scoped create approval", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-messages-write-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "created.txt");
  let journal: Journal | undefined;
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const approvals: ManagedFileWriteApprovalRequest[] = [];
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async (request) => {
        approvals.push(request);
        return {
          approvalId: `approval-${request.callId}`,
          approvalBinding: request.approvalBinding,
        };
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
        identity: { ...identity, sessionId: "session-messages-write" },
        clientId: "client-messages",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "messages-write-create",
        payload: { text: "create a notes file" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-messages-write" },
          clientId: "client-messages",
          execution,
        }),
      }),
    );
    expect(submissionStatus(submitted.response)).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("Messages write did not retain its admission");

    const selection = {
      accountId: "messages-write-account",
      apiKey: "messages-write-key",
      model: "messages-model",
    };
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      requestBodies.push(requestBody(init));
      return requestBodies.length === 1
        ? syntheticMessagesResponse("message-write", [
            toolUse("call-messages-write", "write", {
              path: "allowed/created.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "created by Messages\n",
            }),
          ])
        : syntheticMessagesResponse("message-write-final", [
            { type: "text", text: "Created the file." },
          ]);
    };
    const turn = await runAdmittedMessagesFileLoop({
      admitted: await startAdmitted(openedJournal, admitted),
      selection,
      journal: openedJournal,
      maxModelRequests: 2,
      maxOutputTokens: 48,
      fetcher,
    });

    expect(turn).toMatchObject({ status: "completed", text: "Created the file." });
    expect(readFileSync(file, "utf8")).toBe("created by Messages\n");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      operation: "create",
      expectedRevision: null,
      path: "allowed/created.txt",
      replacement: "created by Messages\n",
      execution: admitted.execution,
      journalScope: admitted.admission.scope,
    });
    const tools = requestBodies[0]?.["tools"] as readonly ControlObject[] | undefined;
    expect(tools?.map((tool) => tool["name"])).toEqual([
      "read",
      "edit",
      "write",
      "workspace_search",
      "glob",
      "todo",
      "har",
    ]);
    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    const results = record(continuation?.[2])["content"] as readonly ControlValue[] | undefined;
    expect(JSON.parse(record(results?.[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "write",
      mode: "create",
    });
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("admitted Messages loops preserve native tool pairs", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-messages-loop-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  let journal: Journal | undefined;
  let releaseFirst: (() => void) | undefined;
  const outstanding: Promise<unknown>[] = [];
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(file, "before\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;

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
      journal: openedJournal,
    });
    const admit = async (sequenceId: string, text: string, sessionId: string) => {
      const submit = createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId },
          clientId: "client-messages",
          execution,
        },
      });
      const submitted = await submit(submitFrame(sequenceId, text, sessionId));
      expect(submissionStatus(submitted.response)).toBe("admitted");
      if (!submitted.admitted) throw new Error("client handler did not retain admission");
      return submitted.admitted;
    };

    const messageAdmission = await admit(
      "messages-loop-main",
      "read and update notes",
      "session-cross-provider-queue",
    );
    const expectedSelection = {
      accountId: "messages-account",
      apiKey: "messages-test-key",
      model: "messages-model",
    };
    let firstEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      firstEntered = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const requestOrder: string[] = [];
    const requests: Record<string, unknown>[] = [];
    const headers: Headers[] = [];
    let messageRequests = 0;
    const messagesFetcher: typeof fetch = async (_url, init) => {
      messageRequests++;
      requestOrder.push(`messages-${messageRequests}`);
      requests.push(requestBody(init));
      headers.push(new Headers(init?.headers));
      if (messageRequests === 1) {
        firstEntered();
        await firstGate;
        return syntheticMessagesResponse("message-read", [
          thinkingBlock("signed-thinking-1"),
          toolUse("call-messages-read", "read", { path: "allowed/notes.txt" }),
        ]);
      }
      if (messageRequests === 2) {
        return syntheticMessagesResponse("message-edit", [
          thinkingBlock("signed-thinking-2"),
          toolUse("call-messages-edit", "edit", {
            path: "allowed/notes.txt",
            expectedRevision: revision("before\n"),
            replacement: "after\n",
          }),
        ]);
      }
      if (messageRequests === 3) {
        return syntheticMessagesResponse("message-final", [
          { type: "text", text: "Updated the notes." },
        ]);
      }
      throw new Error("Messages loop exceeded its captured request ceiling");
    };
    const messagesInput = {
      admitted: await startAdmitted(openedJournal, messageAdmission),
      selection: { ...expectedSelection },
      journal: openedJournal,
      maxModelRequests: 3,
      maxOutputTokens: 37,
      fetcher: messagesFetcher,
    };
    const messagesPromise = runAdmittedMessagesFileLoop(messagesInput);
    outstanding.push(messagesPromise);
    expect(runAdmittedMessagesFileLoop(messagesInput)).toBe(messagesPromise);
    await entered;

    const queuedAdmission = await admit(
      "responses-loop-queued",
      "wait for the active provider turn",
      "session-cross-provider-queue",
    );
    let responseRequests = 0;
    const responsePromise = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(openedJournal, queuedAdmission),
      selection: {
        accountId: "responses-account",
        apiKey: "responses-test-key",
        model: "responses-model",
      },
      journal: openedJournal,
      maxModelRequests: 2,
      fetcher: async () => {
        responseRequests++;
        requestOrder.push(`responses-${responseRequests}`);
        throw new Error("synthetic Responses delivery uncertainty");
      },
    });
    outstanding.push(responsePromise);
    await Promise.resolve();
    expect(responseRequests).toBe(0);
    messagesInput.selection.apiKey = "mutated-api-key";
    messagesInput.selection.model = "mutated-model";
    messagesInput.maxModelRequests = 1;
    messagesInput.maxOutputTokens = 1;
    releaseFirst?.();

    const [messagesResult, queuedResult] = await Promise.all([messagesPromise, responsePromise]);
    expect(messagesResult).toMatchObject({ status: "completed", text: "Updated the notes." });
    expect(queuedResult).toMatchObject({ status: "context-unavailable" });
    expect(requestOrder).toEqual(["messages-1", "messages-2", "messages-3"]);
    expect(responseRequests).toBe(0);
    expect(readFileSync(file).equals(Buffer.from("after\n"))).toBe(true);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ callId: "call-messages-edit", path: "allowed/notes.txt" });

    expect(requests).toHaveLength(3);
    for (const body of requests) {
      expect(body["model"]).toBe(expectedSelection.model);
      expect(body["max_tokens"]).toBe(37);
    }
    expect(headers.map((header) => header.get("x-api-key"))).toEqual([
      expectedSelection.apiKey,
      expectedSelection.apiKey,
      expectedSelection.apiKey,
    ]);

    const firstMessages = requests[0]?.["messages"] as ControlValue[] | undefined;
    const secondMessages = requests[1]?.["messages"] as ControlValue[] | undefined;
    const thirdMessages = requests[2]?.["messages"] as ControlValue[] | undefined;
    expect(firstMessages).toEqual([{ role: "user", content: "read and update notes" }]);
    expect(secondMessages).toHaveLength(3);
    expect(record(secondMessages?.[1])).toEqual({
      role: "assistant",
      content: [
        thinkingBlock("signed-thinking-1"),
        toolUse("call-messages-read", "read", { path: "allowed/notes.txt" }),
      ],
    });
    const readResults = record(secondMessages?.[2])["content"] as ControlValue[];
    expect(readResults).toHaveLength(1);
    expect(record(readResults[0])).toMatchObject({
      type: "tool_result",
      tool_use_id: "call-messages-read",
      content: expect.any(String),
    });
    expect(JSON.parse(record(readResults[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: "before\n",
      revision: revision("before\n"),
    });

    expect(thirdMessages).toHaveLength(5);
    expect(thirdMessages?.slice(0, 3)).toEqual(secondMessages);
    expect(record(thirdMessages?.[3])).toEqual({
      role: "assistant",
      content: [
        thinkingBlock("signed-thinking-2"),
        toolUse("call-messages-edit", "edit", {
          path: "allowed/notes.txt",
          expectedRevision: revision("before\n"),
          replacement: "after\n",
        }),
      ],
    });
    const editResults = record(thirdMessages?.[4])["content"] as ControlValue[];
    expect(editResults).toMatchObject([
      {
        type: "tool_result",
        tool_use_id: "call-messages-edit",
        content: expect.any(String),
      },
    ]);
    expect(JSON.parse(record(editResults[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "edit",
      revision: revision("after\n"),
    });

    const messageReceipt = await openedJournal.readSubmission(messageAdmission.admission.scope);
    const messageEffects = new Map(
      messageReceipt?.effects.map((effect) => [effect.effectId, effect]),
    );
    for (const effectId of [
      "__sypi_messages_file_loop_round_1__",
      "call-messages-read",
      "__sypi_messages_file_loop_round_2__",
      "call-messages-edit",
      "__sypi_messages_file_loop_round_3__",
    ]) {
      expect(messageEffects.get(effectId)).toMatchObject({
        outcome: "completed",
        recovery: "completed",
        resultSequence: expect.any(String),
      });
    }
    const queuedReceipt = await openedJournal.readSubmission(queuedAdmission.admission.scope);
    expect(queuedReceipt?.effects).toEqual([]);

    const changedSelection = await runAdmittedMessagesFileLoop({
      ...messagesInput,
      selection: { ...expectedSelection, model: "different-model" },
      fetcher: async () => {
        throw new Error("changed selection must not start another request");
      },
    });
    expect(changedSelection).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-intent",
      messages: messagesResult.messages,
      toolResults: messagesResult.toolResults,
    });
    const changedLimits = await runAdmittedMessagesFileLoop({
      ...messagesInput,
      maxModelRequests: 4,
      maxOutputTokens: 38,
      fetcher: async () => {
        throw new Error("changed limits must not start another request");
      },
    });
    expect(changedLimits).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-intent",
    });
    let crossProviderRequests = 0;
    const changedProvider = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(openedJournal, messageAdmission),
      selection: {
        accountId: "responses-other-account",
        apiKey: "responses-other-key",
        model: "responses-model",
      },
      journal: openedJournal,
      maxModelRequests: 3,
      fetcher: async () => {
        crossProviderRequests++;
        throw new Error("changed provider must not start another request");
      },
    });
    expect(changedProvider).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-intent",
    });
    expect(crossProviderRequests).toBe(0);
    expect(messageRequests).toBe(3);

    const fileBeforeInvalid = readFileSync(file);
    const approvalsBeforeInvalid = approvals.length;
    const invalidAdmission = await admit(
      "messages-invalid-batch",
      "reject unsupported file tool before any effect",
      "session-invalid-batch",
    );
    const invalidResult = await runAdmittedMessagesFileLoop({
      admitted: await startAdmitted(openedJournal, invalidAdmission),
      selection: expectedSelection,
      journal: openedJournal,
      maxModelRequests: 3,
      maxOutputTokens: 37,
      fetcher: async () =>
        syntheticMessagesResponse("message-invalid", [
          thinkingBlock("signed-invalid"),
          toolUse("call-invalid-edit", "edit", {
            path: "allowed/notes.txt",
            expectedRevision: revision("after\n"),
            replacement: "must not change\n",
          }),
          toolUse("call-unsupported", "read_file", { path: "allowed/notes.txt" }),
        ]),
    });
    // Both calls were answered as not run; the provider repeating them ends the turn.
    expect(invalidResult).toMatchObject({
      status: "invalid-tool-batch",
      reason: "duplicate-call",
    });
    expect(approvals).toHaveLength(approvalsBeforeInvalid);
    expect(readFileSync(file).equals(fileBeforeInvalid)).toBe(true);
    expect(
      (await openedJournal.readSubmission(invalidAdmission.admission.scope))?.effects.map(
        (effect) => effect.effectId,
      ),
    ).not.toContain("call-invalid-edit");

    const unknownAdmission = await admit(
      "messages-unknown-outcome",
      "preserve the read after transport uncertainty",
      "session-unknown-outcome",
    );
    let unknownRequests = 0;
    const unknownInput = {
      admitted: await startAdmitted(openedJournal, unknownAdmission),
      selection: expectedSelection,
      journal: openedJournal,
      maxModelRequests: 3,
      maxOutputTokens: 37,
      fetcher: async (): Promise<Response> => {
        unknownRequests++;
        if (unknownRequests === 1) {
          return syntheticMessagesResponse("message-unknown-read", [
            thinkingBlock("signed-unknown"),
            toolUse("call-unknown-read", "read", { path: "allowed/notes.txt" }),
          ]);
        }
        throw new Error("synthetic Messages delivery uncertainty");
      },
    };
    const unknownPromise = runAdmittedMessagesFileLoop(unknownInput);
    const unknownResult = await unknownPromise;
    expect(unknownResult).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      toolResults: [
        { callId: "call-unknown-read", result: { status: "completed", text: "after\n" } },
      ],
    });
    expect(runAdmittedMessagesFileLoop(unknownInput)).toBe(unknownPromise);
    expect(unknownRequests).toBe(2);
    const unknownReceipt = await openedJournal.readSubmission(unknownAdmission.admission.scope);
    const unknownEffects = new Map(
      unknownReceipt?.effects.map((effect) => [effect.effectId, effect]),
    );
    expect(unknownEffects.get("call-unknown-read")).toMatchObject({
      outcome: "completed",
      recovery: "completed",
      resultSequence: expect.any(String),
    });
    expect(unknownEffects.get("__sypi_messages_file_loop_round_2__")).toMatchObject({
      outcome: null,
      resultSequence: null,
      recovery: "outcome-unknown",
    });
    expect(readFileSync(file).equals(Buffer.from("after\n"))).toBe(true);
  } finally {
    releaseFirst?.();
    await Promise.allSettled(outstanding);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

// Many provider turns and SQLite journal-worker round trips: too slow under load for the default timeout.
it("Messages MCP calls preserve admitted binding without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-messages-mcp-"));
  const workspace = join(directory, "workspace");
  mkdirSync(workspace);
  const openedJournal = await openJournal(join(directory, "journal.sqlite"));
  const catalogue = new CurrentMcpCatalogue("tools");
  const calls: unknown[] = [];
  let inputPattern = "^[a-z]+$";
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
        if (call.method === "initialize") {
          push(
            encodeRpcResponse(call.id, {
              result: {
                protocolVersion: "2025-11-25",
                serverInfo: { name: "synthetic", version: "1" },
                capabilities: { tools: {} },
              },
            }),
          );
        }
        if (call.method === "tools/list") {
          push(
            encodeRpcResponse(call.id, {
              result: {
                tools: [
                  {
                    name: "echo",
                    description: "Echo approved input",
                    inputSchema: {
                      type: "object",
                      properties: {
                        text: { type: "string", minLength: 1, pattern: inputPattern },
                      },
                      required: ["text"],
                      additionalProperties: false,
                    },
                  },
                ],
              },
            }),
          );
        }
        if (call.method === "tools/call") {
          calls.push(call.params);
          push(
            encodeRpcResponse(call.id, {
              result: { content: [{ type: "text", text: "safe" }] },
            }),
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
        if (closed) return;
        closed = true;
        rejectReceiver?.(new Error("closed"));
        receiver = undefined;
        rejectReceiver = undefined;
      },
    };
  };
  try {
    const enable = (generation: string) =>
      catalogue.enable({
        source: "server",
        context: "workspace",
        account: "synthetic",
        version: "1",
        generation,
        enabled: true,
        signal: new AbortController().signal,
        isCurrentAuthority: () => true,
        createTransport,
      });
    const [entry] = await enable("1");
    if (!entry) throw new Error("missing Messages MCP tool");

    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal: openedJournal,
    });
    const submitted = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-messages-mcp" },
        clientId: "client-messages",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "messages-mcp",
        payload: { text: "Use the selected echo tool" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-messages-mcp" },
          clientId: "client-messages",
          execution,
        }),
      }),
    );
    if (!submitted.admitted) throw new Error("Messages MCP call was not admitted");

    const authorizationInputs: unknown[] = [];
    const binding: SelectedMcpTool = {
      alias: "selected_echo",
      catalogue,
      entry,
      execution: submitted.admitted.execution,
      authorizeInvocation: (input) => {
        authorizationInputs.push(input);
        return true;
      },
    };
    const selection = {
      accountId: "messages-mcp-account",
      apiKey: "messages-mcp-key",
      model: "messages-model",
    };
    const requestBodies: Record<string, unknown>[] = [];
    const observations: ContributorObservation[] = [];
    const input = {
      admitted: await startAdmitted(openedJournal, submitted.admitted),
      selection,
      journal: openedJournal,
      maxModelRequests: 2,
      maxOutputTokens: 37,
      mcpTools: [binding],
      recordContributors: (observation: ContributorObservation) => observations.push(observation),
      fetcher: async (_url: string | URL | Request, init?: RequestInit) => {
        requestBodies.push(requestBody(init));
        return requestBodies.length === 1
          ? syntheticMessagesResponse("message-mcp-call", [
              thinkingBlock("signed-mcp-call"),
              toolUse("call-messages-mcp", "selected_echo", { text: "safe" }),
            ])
          : syntheticMessagesResponse("message-mcp-final", [{ type: "text", text: "done" }]);
      },
    };

    for (const alias of ["write", "command", "search"] as const) {
      expect(() =>
        runAdmittedMessagesFileLoop({
          ...input,
          mcpTools: [{ ...binding, alias }],
        }),
      ).toThrow("MCP tool alias is invalid or duplicated");
    }
    expect(() => runAdmittedMessagesFileLoop({ ...input, mcpTools: [binding, binding] })).toThrow(
      "MCP tool alias is invalid or duplicated",
    );
    expect(requestBodies).toHaveLength(0);
    expect(calls).toHaveLength(0);

    const turnPromise = runAdmittedMessagesFileLoop(input);
    expect(runAdmittedMessagesFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn).toMatchObject({ status: "completed", text: "done" });
    expect(turn.toolResults).toMatchObject([
      {
        callId: "call-messages-mcp",
        result: {
          status: "completed",
          operation: "mcp-tool",
          value: { content: [{ type: "text", text: "safe" }] },
        },
      },
    ]);
    expect(requestBodies).toHaveLength(2);
    expect(calls).toEqual([{ name: "echo", arguments: { text: "safe" }, _meta: anyMeta }]);
    const expectedAuthorizationInput = {
      entry,
      arguments: { text: "safe" },
      execution: submitted.admitted.execution,
      scope: submitted.admitted.admission.scope,
    };
    expect(authorizationInputs).toEqual([expectedAuthorizationInput, expectedAuthorizationInput]);

    const firstTools = requestBodies[0]?.["tools"] as readonly ControlObject[] | undefined;
    expect(firstTools?.map((tool) => tool["name"])).toEqual([
      "read",
      "edit",
      "workspace_search",
      "glob",
      "todo",
      "har",
      "selected_echo",
    ]);
    expect(firstTools?.[6]).toEqual({
      name: "selected_echo",
      description: "Echo approved input",
      input_schema: entry.descriptor["inputSchema"],
    });
    const firstToolContributors = observations
      .find(({ effectId }) => effectId === `${LOOP_REQUEST_PREFIX}1__`)
      ?.contributors.filter(({ redacted }) => redacted.kind === "tool-definition")
      .map(({ sourceId }) => sourceId);
    expect(firstToolContributors).toContain("builtin-tool-v1:read");
    expect(firstToolContributors).toContain("builtin-tool-v1:edit");
    expect(firstToolContributors).toContain("builtin-tool-v1:workspace_search");
    expect(firstToolContributors).toContain("unknown");

    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    expect(record(continuation?.[1])).toEqual({
      role: "assistant",
      content: [
        thinkingBlock("signed-mcp-call"),
        toolUse("call-messages-mcp", "selected_echo", { text: "safe" }),
      ],
    });
    const toolResults = record(continuation?.[2])["content"] as readonly ControlValue[];
    expect(toolResults).toMatchObject([
      {
        type: "tool_result",
        tool_use_id: "call-messages-mcp",
        content: expect.any(String),
      },
    ]);
    expect(JSON.parse(record(toolResults[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "mcp-tool",
      value: { content: [{ type: "text", text: "safe" }] },
    });

    const receipt = await openedJournal.readSubmission(submitted.admitted.admission.scope);
    expect(receipt?.effects.find(({ effectId }) => effectId === "call-messages-mcp")).toMatchObject(
      {
        operationDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
        outcome: "completed",
        recovery: "completed",
        resultSequence: expect.any(String),
      },
    );
    for (const field of ["profileId", "runId", "generation", "configRevision"] as const) {
      const next = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: `session-messages-mismatch-${field}` },
          clientId: "client-messages",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: `messages-mismatch-${field}`,
          payload: { text: "Use the selected echo tool" },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId: `session-messages-mismatch-${field}` },
            clientId: "client-messages",
            execution,
          }),
        }),
      );
      if (!next.admitted) throw new Error("Messages binding mismatch was not admitted");
      const bodies: Record<string, unknown>[] = [];
      const callsBefore = calls.length;
      const mismatchedExecution: ExecutionIdentity = {
        ...next.admitted.execution,
        [field]: `mismatch-${field}`,
      };
      const outcome = await runAdmittedMessagesFileLoop({
        ...input,
        admitted: await startAdmitted(openedJournal, next.admitted),
        mcpTools: [{ ...binding, execution: mismatchedExecution }],
        fetcher: async (_url: string | URL | Request, init?: RequestInit) => {
          bodies.push(requestBody(init));
          return syntheticMessagesResponse(`message-mismatch-${field}`, [
            toolUse(`call-mismatch-${field}`, "selected_echo", { text: "safe" }),
          ]);
        },
      });
      expect(
        (bodies[0]?.["tools"] as readonly ControlObject[] | undefined)?.map((tool) => tool["name"]),
      ).toEqual(["read", "edit", "workspace_search", "glob", "todo", "har"]);
      expect(outcome).toMatchObject({ status: "invalid-tool-batch", reason: "duplicate-call" });
      expect(calls).toHaveLength(callsBefore);
    }
    const unknownAdmission = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-messages-mcp-unknown" },
        clientId: "client-messages",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "messages-mcp-unknown",
        payload: { text: "Use the selected echo tool" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-messages-mcp-unknown" },
          clientId: "client-messages",
          execution,
        }),
      }),
    );
    if (!unknownAdmission.admitted)
      throw new Error("Messages MCP unknown-outcome turn was not admitted");
    const unknownBodies: Record<string, unknown>[] = [];
    let unknownRequests = 0;
    const callsBeforeUnknown = calls.length;
    const unknownInput = {
      ...input,
      admitted: await startAdmitted(openedJournal, unknownAdmission.admitted),
      mcpTools: [{ ...binding, execution: unknownAdmission.admitted.execution }],
      maxModelRequests: 3,
      fetcher: async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        unknownRequests++;
        unknownBodies.push(requestBody(init));
        if (unknownRequests === 1) {
          return syntheticMessagesResponse("message-mcp-unknown-call", [
            toolUse("call-mcp-before-unknown", "selected_echo", { text: "safe" }),
          ]);
        }
        throw new Error("synthetic Messages delivery uncertainty");
      },
    };
    const unknownPromise = runAdmittedMessagesFileLoop(unknownInput);
    const unknownResult = await unknownPromise;
    expect(unknownResult).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      toolResults: [
        {
          callId: "call-mcp-before-unknown",
          result: { status: "completed", operation: "mcp-tool" },
        },
      ],
    });
    expect(unknownRequests).toBe(2);
    expect(runAdmittedMessagesFileLoop(unknownInput)).toBe(unknownPromise);
    expect(calls).toHaveLength(callsBeforeUnknown + 1);
    const unknownReceipt = await openedJournal.readSubmission(
      unknownAdmission.admitted.admission.scope,
    );
    expect(
      unknownReceipt?.effects.find(({ effectId }) => effectId === "call-mcp-before-unknown"),
    ).toMatchObject({
      outcome: "completed",
      recovery: "completed",
      resultSequence: expect.any(String),
    });
    expect(
      unknownReceipt?.effects.find(({ effectId }) => effectId === `${LOOP_REQUEST_PREFIX}2__`),
    ).toMatchObject({ outcome: null, recovery: "outcome-unknown", resultSequence: null });
    const unknownContinuation = unknownBodies[1]?.["messages"] as
      | readonly ControlValue[]
      | undefined;
    expect(record(unknownContinuation?.[1])["content"]).toMatchObject([
      toolUse("call-mcp-before-unknown", "selected_echo", { text: "safe" }),
    ]);
    for (const change of ["before-request", "between-rounds", "replacement"] as const) {
      const [currentEntry] = await enable(`current-${change}`);
      if (!currentEntry) throw new Error("missing current Messages MCP tool");
      const next = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: `session-messages-${change}` },
          clientId: "client-messages",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: `messages-${change}`,
          payload: { text: "Use the selected echo tool" },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId: `session-messages-${change}` },
            clientId: "client-messages",
            execution,
          }),
        }),
      );
      if (!next.admitted) throw new Error("Messages discovery case was not admitted");
      const bodies: Record<string, unknown>[] = [];
      const callsBefore = calls.length;
      const replacementObservations: boolean[] = [];
      const pending = runAdmittedMessagesFileLoop({
        ...input,
        admitted: await startAdmitted(openedJournal, next.admitted),
        mcpTools: [{ ...binding, entry: currentEntry, execution: next.admitted.execution }],
        fetcher: async (_url: string | URL | Request, init?: RequestInit) => {
          bodies.push(requestBody(init));
          if (change === "before-request" || bodies.length === 2) {
            return syntheticMessagesResponse(`message-${change}-final`, [
              { type: "text", text: "done" },
            ]);
          }
          if (change === "replacement") {
            inputPattern = "^[A-Z]+$";
            const [replacement] = await enable("replacement-generation");
            replacementObservations.push(
              replacement !== undefined &&
                replacement !== currentEntry &&
                JSON.stringify(replacement.descriptor["inputSchema"]) !==
                  JSON.stringify(currentEntry.descriptor["inputSchema"]),
            );
          } else catalogue.disable();
          return syntheticMessagesResponse(`message-${change}-call`, [
            toolUse(`call-${change}`, "selected_echo", { text: "safe" }),
          ]);
        },
      });
      if (change === "before-request") catalogue.disable();
      const outcome = await pending;
      expect(outcome).toMatchObject({ status: "completed", text: "done" });
      expect(bodies).toHaveLength(change === "before-request" ? 1 : 2);
      expect(
        (bodies[0]?.["tools"] as readonly ControlObject[] | undefined)?.map((tool) => tool["name"]),
      ).toEqual(
        change === "before-request"
          ? ["read", "edit", "workspace_search", "glob", "todo", "har"]
          : ["read", "edit", "workspace_search", "glob", "todo", "har", "selected_echo"],
      );
      expect(
        (bodies.at(-1)?.["tools"] as readonly ControlObject[] | undefined)?.map(
          (tool) => tool["name"],
        ),
      ).toEqual(["read", "edit", "workspace_search", "glob", "todo", "har"]);
      expect(calls).toHaveLength(callsBefore);
      expect(replacementObservations).toEqual(change === "replacement" ? [true] : []);
      expect(outcome.toolResults).toMatchObject(
        change === "before-request"
          ? []
          : [{ callId: `call-${change}`, result: { status: "denied", reason: "policy" } }],
      );
    }
    for (const change of ["intent-control", "intent-disable", "contributors-disable"] as const) {
      const [currentEntry] = await enable(`current-${change}`);
      if (!currentEntry) throw new Error("missing Messages intent-boundary tool");
      const next = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: `session-messages-${change}` },
          clientId: "client-messages",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: `messages-${change}`,
          payload: { text: "Use the selected echo tool" },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId: `session-messages-${change}` },
            clientId: "client-messages",
            execution,
          }),
        }),
      );
      if (!next.admitted) throw new Error("Messages intent-boundary case was not admitted");
      let enterIntent: (() => void) | undefined;
      let releaseIntent: (() => void) | undefined;
      const enteredIntent = new Promise<void>((resolve) => {
        enterIntent = resolve;
      });
      const intentReleased = new Promise<void>((resolve) => {
        releaseIntent = resolve;
      });
      const recordedIntents: ControlValue[] = [];
      const contributorObservations: ContributorObservation[] = [];
      const journal = {
        ...openedJournal,
        recordIntent: async (...args: Parameters<typeof openedJournal.recordIntent>) => {
          const recorded = await openedJournal.recordIntent(...args);
          if (args[1] === `${LOOP_REQUEST_PREFIX}1__`) {
            recordedIntents.push(args[2]);
            enterIntent?.();
            await intentReleased;
          }
          return recorded;
        },
      };
      const bodies: Record<string, unknown>[] = [];
      const intentInput = {
        ...input,
        admitted: await startAdmitted(journal, next.admitted),
        journal,
        mcpTools: [{ ...binding, entry: currentEntry, execution: next.admitted.execution }],
        recordContributors: (observation: ContributorObservation) => {
          contributorObservations.push(observation);
          observations.push(observation);
          if (change === "contributors-disable") catalogue.disable();
        },
        fetcher: async (_url: string | URL | Request, init?: RequestInit) => {
          bodies.push(requestBody(init));
          return syntheticMessagesResponse(`message-${change}-final`, [
            { type: "text", text: "done" },
          ]);
        },
      };
      const pending = runAdmittedMessagesFileLoop(intentInput);
      await enteredIntent;
      if (change === "intent-disable") catalogue.disable();
      releaseIntent?.();
      const outcome = await pending;
      expect(runAdmittedMessagesFileLoop(intentInput)).toBe(pending);
      expect(bodies).toHaveLength(change === "intent-control" ? 1 : 0);
      expect(outcome).toMatchObject({
        status: change === "intent-control" ? "completed" : "context-unavailable",
      });
      expect(
        bodies.map((body) =>
          (body["tools"] as readonly ControlObject[]).map((tool) => tool["name"]),
        ),
      ).toEqual(
        change === "intent-control"
          ? [["read", "edit", "workspace_search", "glob", "todo", "har", "selected_echo"]]
          : [],
      );
      expect(recordedIntents).toMatchObject([
        {
          body: {
            tools: [
              { name: "read" },
              { name: "edit" },
              { name: "workspace_search" },
              { name: "glob" },
              { name: "todo" },
              { name: "har" },
              { name: "selected_echo" },
            ],
          },
        },
      ]);
      expect(contributorObservations).toHaveLength(1);
      expect(contributorObservations.map(({ effectId }) => effectId)).toEqual([
        `${LOOP_REQUEST_PREFIX}1__`,
      ]);
      const recorded = await openedJournal.readSubmission(next.admitted.admission.scope);
      expect(
        recorded?.effects.find(({ effectId }) => effectId === `${LOOP_REQUEST_PREFIX}1__`),
      ).toMatchObject({
        outcome: change === "intent-control" ? "completed" : "cancelled",
        recovery: change === "intent-control" ? "completed" : "cancelled",
        resultSequence: expect.any(String),
      });
    }
  } finally {
    catalogue.disable();
    await openedJournal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("stopped Messages text continues in the next message without settling unknown effects", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stopped-messages-text-"));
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
    const submitted = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-stopped-messages" },
        clientId: "client-messages",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "messages-stopped-text",
        payload: { text: "keep stopped provider text" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-stopped-messages" },
          clientId: "client-messages",
          execution,
        }),
      }),
    );
    expect(submissionStatus(submitted.response)).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("Messages stop test did not retain its admission");

    const selection = {
      accountId: "stopped-messages-account",
      apiKey: "stopped-messages-key",
      model: "messages-model",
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
        if (text === "Stopped Messages text.") stop.abort();
      },
      fetcher: async (): Promise<Response> => {
        requests++;
        return interruptedMessagesResponse(stop.signal);
      },
    };
    const turnPromise = runAdmittedMessagesFileLoop(input);
    expect(runAdmittedMessagesFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn).toMatchObject({
      status: "stopped",
      toolResults: [],
      messages: [{ status: "unknown", text: "Stopped Messages text." }],
    });
    expect(requests).toBe(1);

    const submissionScope = admitted.admission.scope;
    const receipt = await openedJournal.readSubmission(submissionScope);
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({
      effectId: "__sypi_messages_file_loop_round_1__",
      outcome: null,
      recovery: "outcome-unknown",
    });
    const conversationScope = {
      ...submissionScope,
      profileId: admitted.admission.profileId,
    };
    const firstCut = await openedJournal.conversation.readRequestCut(
      conversationScope,
      "__sypi_messages_file_loop_round_1__",
    );
    if (!firstCut) throw new Error("Messages request did not capture its canonical history");
    expect(await openedJournal.conversation.readLatestAssistantText(conversationScope)).toBe(
      "Stopped Messages text.",
    );
    await expect(
      openedJournal.conversation.captureRequestCut({
        ...conversationScope,
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        requestId: "__sypi_messages_file_loop_round_2__",
      }),
    ).rejects.toThrow("completed conversation submissions cannot start another request");
    expect(persistedAssistantRecord).toMatchObject({
      kind: "assistant-message",
      profileId: admitted.admission.profileId,
      content: { text: "Stopped Messages text." },
      provider: {
        providerId: firstCut.providerId,
        accountBindingId: selection.accountId,
        opaque: [{ type: "text", text: "Stopped Messages text." }],
      },
    });
    expect(persistedAssistantRecord?.provider?.opaque).toEqual([
      { type: "text", text: "Stopped Messages text." },
    ]);

    const followupBodies: Record<string, unknown>[] = [];
    const next = await createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-stopped-messages" },
        clientId: "client-messages",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "fixture-submit", {
        sequenceId: "messages-after-stop",
        payload: { text: "after the stop" },
        selectionRevision: issueClientSelectionToken({
          identity: { ...identity, sessionId: "session-stopped-messages" },
          clientId: "client-messages",
          execution,
        }),
      }),
    );
    expect(submissionStatus(next.response)).toBe("admitted");
    if (!next.admitted) throw new Error("Messages follow-up did not retain its admission");
    const followup = await runAdmittedMessagesFileLoop({
      admitted: await startAdmitted(monitoredJournal, next.admitted),
      selection,
      journal: monitoredJournal,
      maxModelRequests: 1,
      maxOutputTokens: 32,
      fetcher: async (_url, init): Promise<Response> => {
        followupBodies.push(requestBody(init));
        return syntheticMessagesResponse("message-continued", [
          { type: "text", text: "Continued." },
        ]);
      },
    });
    expect(followup).toMatchObject({ status: "completed" });
    expect(followupBodies).toHaveLength(1);
    expect(JSON.stringify(followupBodies[0]?.["messages"])).toContain("Stopped Messages text.");
    expect((await openedJournal.readSubmission(submissionScope))?.effects[0]?.outcome).toBeNull();
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("stopping the Messages tool phase keeps paired history for the next message", async () => {
  // The run stops between two reads, so they must run one after the other.
  setParallelReads(false);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-messages-tool-stop-"));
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
    const admit = async (sessionId: string, sequenceId: string, text: string) => {
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId },
          clientId: "client-messages",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId,
          payload: { text },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId },
            clientId: "client-messages",
            execution,
          }),
        }),
      );
      expect(submissionStatus(submitted.response)).toBe("admitted");
      if (!submitted.admitted) throw new Error("client handler did not retain admission");
      return submitted.admitted;
    };
    const selection = {
      accountId: "messages-account",
      apiKey: "messages-test-key",
      model: "messages-model",
    };
    const read = (id: string) => toolUse(id, "read", { path: "allowed/notes.txt" });
    const edit = toolUse("call-edit", "edit", {
      path: "allowed/notes.txt",
      expectedRevision: revision("before\n"),
      replacement: "after\n",
    });
    const continueSession = async (sessionId: string, sequenceId: string) => {
      let messages: unknown;
      const next = await runAdmittedMessagesFileLoop({
        admitted: await startAdmitted(
          stoppingJournal,
          await admit(sessionId, sequenceId, "keep going"),
        ),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        maxOutputTokens: 32,
        fetcher: async (_url, init): Promise<Response> => {
          messages = requestBody(init)["messages"];
          return syntheticMessagesResponse(`${sequenceId}-reply`, [
            { type: "text", text: "continued" },
          ]);
        },
      });
      expect(next).toMatchObject({ status: "completed" });
      return {
        used: blocks(messages, "assistant", "tool_use").map((block) => block["id"]),
        answered: blocks(messages, "user", "tool_result").map((block) => block["tool_use_id"]),
        results: blocks(messages, "user", "tool_result"),
      };
    };

    const approvalStop = new AbortController();
    const approvalRun = runAdmittedMessagesFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit("session-approval-stop", "approval-stop", "edit it"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      maxOutputTokens: 32,
      signal: approvalStop.signal,
      fetcher: async () => syntheticMessagesResponse("approval-stop", [edit, read("call-after")]),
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
    const afterApproval = await continueSession("session-approval-stop", "approval-next");
    expect(afterApproval.used).toEqual(["call-edit", "call-after"]);
    expect(afterApproval.answered).toEqual(["call-edit", "call-after"]);

    const betweenStopped = await runAdmittedMessagesFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit("session-between-stop", "between-stop", "read twice"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      maxOutputTokens: 32,
      signal: stopAfterRead.signal,
      fetcher: async () =>
        syntheticMessagesResponse("between-stop", [read("call-read-1"), read("call-read-2")]),
    });
    expect(betweenStopped).toMatchObject({
      status: "stopped",
      toolResults: [
        { callId: "call-read-1", result: { status: "completed", text: "before\n" } },
        { callId: "call-read-2", result: { status: "denied", reason: "stopped" } },
      ],
    });
    const afterBetween = await continueSession("session-between-stop", "between-next");
    expect(afterBetween.used).toEqual(["call-read-1", "call-read-2"]);
    expect(afterBetween.answered).toEqual(["call-read-1", "call-read-2"]);
    expect(afterBetween.results[0]?.["content"]).toContain('"status":"completed"');
    expect(afterBetween.results[1]).toMatchObject({ is_error: true });
    expect(JSON.parse(afterBetween.results[1]?.["content"] as string)).toEqual({
      status: "denied",
      reason: "stopped",
    });
  } finally {
    setParallelReads(true);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

const blocks = (messages: unknown, role: string, type: string) =>
  (messages as ControlObject[])
    .filter((message) => message["role"] === role)
    .flatMap((message) => message["content"] as ControlObject[])
    .filter((block) => block["type"] === type);
