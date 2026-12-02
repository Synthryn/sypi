import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  openJournal,
  type Journal,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";

type Provider = "responses" | "messages" | "generate-content";

const execution = {
  profileId: "profile-stale-loop",
  runId: "run-stale-loop",
  generation: "generation-stale-loop",
  configRevision: "revision-stale-loop",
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
    displayName: "Stale Loop Profile",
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

function revision(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new Error("provider request value was not an object");
  return value;
}

function array(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error("provider request value was not an array");
  return value;
}

function serialized(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") throw new Error("provider tool result was not serialized");
  return object(JSON.parse(value) as unknown);
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return object(JSON.parse(init.body) as unknown);
}

function toolCalls(provider: Provider, readCallId: string, editCallId: string): ControlObject[] {
  const readArgs = { path: "allowed/notes.txt" };
  const editArgs = {
    path: "allowed/notes.txt",
    expectedRevision: revision("before\n"),
    replacement: "our attempted edit\n",
  };
  if (provider === "responses") {
    return [
      {
        id: `${readCallId}-item`,
        type: "function_call",
        call_id: readCallId,
        name: "read",
        arguments: JSON.stringify(readArgs),
      },
      {
        id: `${editCallId}-item`,
        type: "function_call",
        call_id: editCallId,
        name: "edit",
        arguments: JSON.stringify(editArgs),
      },
    ];
  }
  if (provider === "messages") {
    return [
      { type: "tool_use", id: readCallId, name: "read", input: readArgs },
      { type: "tool_use", id: editCallId, name: "edit", input: editArgs },
    ];
  }
  return [
    { functionCall: { id: readCallId, name: "read", args: readArgs } },
    { functionCall: { id: editCallId, name: "edit", args: editArgs } },
  ];
}

function responsesStream(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
    if (item["type"] === "function_call") {
      events.push({
        type: "response.function_call_arguments.done",
        response_id: responseId,
        output_index: outputIndex,
        item_id: item["id"],
        arguments: item["arguments"],
      });
    }
    events.push({
      type: "response.output_item.done",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
  }
  events.push({
    type: "response.completed",
    response_id: responseId,
    response: { id: responseId, status: "completed", output },
  });
  const body = events
    .map((event) => {
      const type = event["type"];
      if (typeof type !== "string") throw new Error("Responses event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function messagesStream(responseId: string, content: readonly ControlObject[]): Response {
  const hasToolUse = content.some((block) => block["type"] === "tool_use");
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: responseId,
        model: "stale-loop-model",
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
    .map((event) => {
      const type = event["type"];
      if (typeof type !== "string") throw new Error("Messages event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function generateContentStream(parts: readonly ControlObject[]): Response {
  return new Response(
    `data: ${JSON.stringify({
      candidates: [{ index: 0, content: { role: "model", parts }, finishReason: "STOP" }],
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function providerResponse(
  provider: Provider,
  calls: readonly ControlObject[],
  final = false,
): Response {
  const finalText = "The external update is preserved.";
  if (provider === "responses") {
    const output = final
      ? [
          {
            id: `${provider}-final-item`,
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: finalText }],
          },
        ]
      : calls;
    return responsesStream(`${provider}-response-${final ? "final" : "tools"}`, output);
  }
  if (provider === "messages") {
    return messagesStream(
      `${provider}-response-${final ? "final" : "tools"}`,
      final ? [{ type: "text", text: finalText }] : calls,
    );
  }
  return generateContentStream(final ? [{ text: finalText }] : calls);
}

function providerRequestId(provider: Provider, round: number): string {
  switch (provider) {
    case "responses":
      return `__sypi_file_loop_provider_round_${round}__`;
    case "messages":
      return `__sypi_messages_file_loop_round_${round}__`;
    case "generate-content":
      return `__sypi_generate_content_file_loop_round_${round}__`;
  }
}

function endpoint(provider: Provider): string {
  switch (provider) {
    case "responses":
      return "https://api.openai.com/v1/responses";
    case "messages":
      return "https://api.anthropic.com/v1/messages";
    case "generate-content":
      return "https://generativelanguage.googleapis.com/v1beta/models/gemini-stale-loop:streamGenerateContent?alt=sse";
  }
}

function assertNativePairs(
  provider: Provider,
  body: Record<string, unknown>,
  nativeCalls: readonly ControlObject[],
  readCallId: string,
  editCallId: string,
  readResult: ControlObject,
  staleResult: ControlObject,
): void {
  if (provider === "responses") {
    const input = array(body["input"]);
    expect(input.slice(1, 3)).toEqual(nativeCalls);
    const outputs = input.slice(3).map(object);
    expect(outputs.map((entry) => entry["call_id"])).toEqual([readCallId, editCallId]);
    expect(serialized(outputs[0]?.["output"])).toEqual(readResult);
    expect(serialized(outputs[1]?.["output"])).toEqual(staleResult);
    return;
  }
  if (provider === "messages") {
    const messages = array(body["messages"]);
    expect(object(messages[1])?.["content"]).toEqual(nativeCalls);
    const results = array(object(messages[2])?.["content"]).map(object);
    expect(results.map((entry) => entry["tool_use_id"])).toEqual([readCallId, editCallId]);
    expect(serialized(results[0]?.["content"])).toEqual(readResult);
    expect(serialized(results[1]?.["content"])).toEqual(staleResult);
    return;
  }
  const contents = array(body["contents"]);
  const assistantParts = array(object(contents[1])?.["parts"]);
  expect(assistantParts).toEqual(nativeCalls);
  const responses = array(object(contents[2])?.["parts"]).map((part) =>
    object(object(part)?.["functionResponse"]),
  );
  expect(responses.map((response) => response?.["id"])).toEqual([readCallId, editCallId]);
  expect(responses.map((response) => response?.["name"])).toEqual(["read", "edit"]);
  expect(responses[0]?.["response"]).toEqual(readResult);
  expect(responses[1]?.["response"]).toEqual(staleResult);
}

function assertIntentMatchesWire(
  provider: Provider,
  operationValue: ControlValue,
  wireBody: Record<string, unknown>,
  accountId: string,
  selectedModel: string,
): void {
  const operation = object(operationValue);
  const expectedKind =
    provider === "responses"
      ? "responses-file-turn"
      : provider === "messages"
        ? "messages-file-turn"
        : "generate-content-file-turn";
  expect(operation["kind"]).toBe(expectedKind);
  expect(operation["accountId"]).toBe(accountId);
  expect(operation["model"]).toBe(selectedModel);
  const recordedBody = object(operation["body"]);
  if (provider === "generate-content") {
    expect(wireBody).toEqual(recordedBody);
    return;
  }
  const { model: wireModel, stream, ...bodyBeforeAdapterFields } = wireBody;
  expect(wireModel).toBe(selectedModel);
  expect(stream).toBe(true);
  expect(bodyBeforeAdapterFields).toEqual(recordedBody);
}

async function qualifyStaleContinuation(provider: Provider): Promise<{
  readonly provider: Provider;
  readonly status: string;
  readonly text: string | undefined;
  readonly requestCount: number;
  readonly toolIntentAttempts: readonly string[];
  readonly retainedContent: string;
}> {
  const temporary = realpathSync(
    mkdtempSync(join(realpathSync(tmpdir()), `sypi-${provider}-stale-continuation-`)),
  );
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const identity = {
    runtimeId: `runtime-${provider}`,
    historyId: `history-${provider}`,
    sessionId: `session-${provider}`,
  };
  const clientId = `client-${provider}`;
  const readCallId = `${provider}-read`;
  const editCallId = `${provider}-edit`;
  const selection = {
    accountId: `${provider}-account`,
    apiKey: `${provider}-synthetic-key`,
    model: provider === "generate-content" ? "gemini-stale-loop" : `${provider}-stale-loop-model`,
  };
  const nativeCalls = toolCalls(provider, readCallId, editCallId);
  const toolIntentAttempts: string[] = [];
  const providerIntents: {
    readonly effectId: string;
    readonly scope: Parameters<Journal["recordIntent"]>[0];
    readonly operation: ControlValue;
  }[] = [];
  const toolEffects = new Set([readCallId, editCallId]);
  const providerEffectPrefix =
    provider === "responses"
      ? "__sypi_file_loop_provider_round_"
      : provider === "messages"
        ? "__sypi_messages_file_loop_round_"
        : "__sypi_generate_content_file_loop_round_";
  let journal: OpenJournal | undefined;
  let releaseApproval!: () => void;
  const approvalBarrier = new Promise<void>((resolve) => {
    releaseApproval = resolve;
  });
  let signalEditRequested!: () => void;
  const editRequested = new Promise<void>((resolve) => {
    signalEditRequested = resolve;
  });
  const approvals: ManagedFileApprovalRequest[] = [];
  let running: Promise<unknown> | undefined;

  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(file, "before\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    const observedJournal: OpenJournal = {
      ...openedJournal,
      build: openedJournal.build,
      conversation: openedJournal.conversation,
      admit: (input) => openedJournal.admit(input),
      recordIntent: (scope, effectId, operation) => {
        if (toolEffects.has(effectId)) toolIntentAttempts.push(effectId);
        if (effectId.startsWith(providerEffectPrefix)) {
          providerIntents.push({ effectId, scope, operation });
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
    journal = observedJournal;

    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        signalEditRequested();
        await approvalBarrier;
        return { approvalId: `approval-${editCallId}` };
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
      journal: observedJournal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId, execution },
    });
    const submitted = await submit(
      encodeRpcRequest("client.session.submit", `rpc-${provider}`, {
        sequenceId: `${provider}-submission`,
        payload: { text: "read the approved file and report if its contents change" },
        selectionRevision: issueClientSelectionToken({ identity, clientId, execution }),
      }),
    );
    const envelope = submitted.response ? parseRpcEnvelope(submitted.response) : undefined;
    if (
      !envelope ||
      envelope.kind !== "response" ||
      "error" in envelope ||
      !isObject(envelope.result) ||
      envelope.result["status"] !== "admitted" ||
      !submitted.admitted
    ) {
      throw new Error("stale continuation submission was not admitted");
    }
    const admitted = submitted.admitted;
    const requestBodies: Record<string, unknown>[] = [];
    const requestHeaders: Headers[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const actualUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      expect(actualUrl).toBe(endpoint(provider));
      requestBodies.push(requestBody(init));
      requestHeaders.push(new Headers(init?.headers));
      if (requestBodies.length === 1) return providerResponse(provider, nativeCalls);
      if (requestBodies.length === 2) return providerResponse(provider, [], true);
      throw new Error(`${provider} loop exceeded its two-request ceiling`);
    };
    const turn =
      provider === "responses"
        ? runAdmittedResponsesFileLoop({
            admitted: await startAdmitted(observedJournal, admitted),
            selection,
            journal: observedJournal,
            maxModelRequests: 2,
            fetcher,
          })
        : provider === "messages"
          ? runAdmittedMessagesFileLoop({
              admitted: await startAdmitted(observedJournal, admitted),
              selection,
              journal: observedJournal,
              maxModelRequests: 2,
              maxOutputTokens: 32,
              fetcher,
            })
          : runAdmittedGenerateContentFileLoop({
              admitted: await startAdmitted(observedJournal, admitted),
              selection,
              journal: observedJournal,
              maxModelRequests: 2,
              maxOutputTokens: 32,
              fetcher,
            });
    running = turn;

    const approvalRequested = await Promise.race([
      editRequested.then(() => true),
      turn.then(
        () => false,
        () => false,
      ),
    ]);
    if (!approvalRequested) {
      throw new Error(`${provider} turn finished before the managed edit reached its barrier`);
    }
    const beforeExternalChange = await openedJournal.readSubmission(admitted.admission.scope);
    expect(toolIntentAttempts).toEqual([readCallId, editCallId]);
    expect(
      beforeExternalChange?.effects.find((effect) => effect.effectId === readCallId),
    ).toMatchObject({
      outcome: "completed",
      recovery: "completed",
    });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      execution: admitted.execution,
      grantId: "workspace-access",
      path: "allowed/notes.txt",
      workspaceRoot: workspace,
      expectedRevision: revision("before\n"),
      replacement: "our attempted edit\n",
      journalScope: admitted.admission.scope,
    });

    const outsideBytes = Buffer.from("external update\n");
    writeFileSync(file, outsideBytes);
    releaseApproval();

    const result = await turn;
    const expectedRead = {
      status: "completed",
      operation: "read",
      text: "before\n",
      revision: revision("before\n"),
    };
    const expectedStale = { status: "stale", revision: revision("external update\n") };
    expect(result).toMatchObject({
      status: "completed",
      text: "The external update is preserved.",
      toolResults: [
        { callId: readCallId, result: expectedRead },
        { callId: editCallId, result: expectedStale },
      ],
    });
    expect(requestBodies).toHaveLength(2);
    const continuationBody = requestBodies[1];
    if (!continuationBody) throw new Error("provider continuation request was missing");
    assertNativePairs(
      provider,
      continuationBody,
      nativeCalls,
      readCallId,
      editCallId,
      expectedRead,
      expectedStale,
    );
    expect(toolIntentAttempts).toEqual([readCallId, editCallId]);
    expect(providerIntents.map(({ effectId }) => effectId)).toEqual([
      providerRequestId(provider, 1),
      providerRequestId(provider, 2),
    ]);
    for (const [index, intent] of providerIntents.entries()) {
      expect(intent.scope).toEqual(admitted.admission.scope);
      const wireBody = requestBodies[index];
      if (!wireBody) throw new Error(`${provider} provider request ${index + 1} was missing`);
      assertIntentMatchesWire(
        provider,
        intent.operation,
        wireBody,
        selection.accountId,
        selection.model,
      );
      expect(JSON.stringify(intent.operation)).not.toContain(selection.apiKey);
    }
    expect(JSON.stringify(requestBodies)).not.toContain(selection.apiKey);
    const authorization = requestHeaders.map((headers) =>
      provider === "responses"
        ? headers.get("authorization")
        : headers.get(provider === "messages" ? "x-api-key" : "x-goog-api-key"),
    );
    expect(authorization).toEqual(
      Array(2).fill(provider === "responses" ? `Bearer ${selection.apiKey}` : selection.apiKey),
    );
    expect(readFileSync(file).equals(outsideBytes)).toBe(true);

    const receipt = await openedJournal.readSubmission(admitted.admission.scope);
    const effects = receipt?.effects.filter((effect) => toolEffects.has(effect.effectId)) ?? [];
    expect(effects).toHaveLength(toolEffects.size);
    const effectIds = effects.map((effect) => effect.effectId);
    expect(new Set(effectIds).size).toBe(effectIds.length);
    expect(new Set(effectIds)).toEqual(toolEffects);
    const effectsById = new Map(effects.map((effect) => [effect.effectId, effect]));
    expect(effectsById.get(readCallId)).toMatchObject({
      effectId: readCallId,
      outcome: "completed",
      recovery: "completed",
      resultSequence: expect.any(String),
    });
    expect(effectsById.get(editCallId)).toMatchObject({
      effectId: editCallId,
      outcome: "cancelled",
      recovery: "cancelled",
      resultSequence: expect.any(String),
    });
    return {
      provider,
      status: result.status,
      text: "text" in result ? result.text : undefined,
      requestCount: requestBodies.length,
      toolIntentAttempts: [...toolIntentAttempts],
      retainedContent: readFileSync(file, "utf8"),
    };
  } finally {
    releaseApproval();
    await running?.catch(() => undefined);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

it("native tool loops continue stale results without replaying completed siblings", async () => {
  for (const provider of ["responses", "messages", "generate-content"] as const) {
    expect(await qualifyStaleContinuation(provider)).toMatchObject({
      provider,
      status: "completed",
      text: "The external update is preserved.",
      requestCount: 2,
      toolIntentAttempts: [`${provider}-read`, `${provider}-edit`],
      retainedContent: "external update\n",
    });
  }
}, 20_000);
