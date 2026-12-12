import { createHash } from "node:crypto";
import { setParallelReads } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileWriteApproval,
  ManagedFileOwnerPort,
  ManagedFileWriteApprovalRequest,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { MAX_FILE_READ_BYTES } from "../../../../packages/runtime/src/tools/file-read.ts";
import { MAX_FILE_SEARCH_RESULTS } from "../../../../packages/runtime/src/tools/file-search.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  openJournal,
  type Journal,
  type JournalScope,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { prepareFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { resumeFileTurnSessions } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import {
  runAdmittedResponsesFileLoop,
  runAdmittedResponsesFileTurn,
} from "../../../../packages/runtime/src/agent/file-turn-loop.ts";

const identity = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };
const execution: ExecutionIdentity = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-a",
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([["profile-a", { status: "available", definition }]]),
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

function submitFrame(
  sequenceId: string,
  text: string,
  sessionId = identity.sessionId,
  clientId = "client-1",
): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    selectionRevision: issueClientSelectionToken({
      identity: { ...identity, sessionId },
      clientId,
      execution,
    }),
  });
}

function functionCall(itemId: string, callId: string, name: string, args: string): ControlObject {
  return { id: itemId, type: "function_call", call_id: callId, name, arguments: args };
}

function messageItem(itemId: string, text: string): ControlObject {
  return {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
}

function syntheticResponse(responseId: string, output: readonly ControlObject[]): Response {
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
    response: {
      id: responseId,
      status: "completed",
      output,
      usage: { input_tokens: 11, output_tokens: 7, provider_extension: { retained: true } },
      provider_extension: { responseId, opaque: ["preserve", 17] },
    },
  });
  const body = events
    .map((value) => {
      const type = value["type"];
      if (typeof type !== "string") throw new Error("synthetic event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function parseResponsesToolOutput(record: ControlValue): ControlValue {
  if (!isControlObject(record) || record["type"] !== "function_call_output") return record;
  const output = record["output"];
  expect(typeof output).toBe("string");
  if (typeof output !== "string") throw new Error("Responses tool output was not serialized");
  return {
    ...record,
    output: parseControlFrame(new TextEncoder().encode(`${output}\n`)).value,
  };
}

function submissionStatus(response: Uint8Array | undefined): string {
  if (!response) throw new Error("client submit handler omitted its response");
  const envelope = parseRpcEnvelope(response);
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error("client submit did not return a successful response");
  }
  const result = envelope.result;
  if (!isControlObject(result)) {
    throw new Error("client submit status was malformed");
  }
  const status = result["status"];
  if (typeof status !== "string") throw new Error("client submit status was missing");
  return status;
}

function isControlObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function revision(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function intentOf(journal: Journal, scope: JournalScope, effectId: string) {
  return journal.readSubmission(scope).then((submission) => {
    const effect = submission?.effects.find((candidate) => candidate.effectId === effectId);
    if (!effect) throw new Error(`journal omitted ${effectId}`);
    return effect;
  });
}

it("admitted Responses turns execute approved file calls without replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-responses-turn-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "before\n");
    writeFileSync(join(workspace, "private.txt"), "private\n");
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
      journal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-1", execution },
    });
    const admit = async (sequenceId: string, text: string, sessionId = sequenceId) => {
      const result = await (
        sessionId === identity.sessionId
          ? submit
          : createClientSubmitHandler({
              runtime,
              trusted: {
                identity: { ...identity, sessionId },
                clientId: "client-1",
                execution,
              },
            })
      )(submitFrame(sequenceId, text, sessionId));
      expect(submissionStatus(result.response)).toBe("admitted");
      if (!result.admitted) throw new Error("client handler did not retain admission");
      return result.admitted;
    };

    const admitted = await admit("submission-main", "do safe file work", identity.sessionId);
    expect(admitted.admission.profile.profile.profileId).toBe("profile-a");
    expect(admitted.admission.profile.profile.sections.appearance.values["theme"]).toBe("day");
    expect(admitted.admission.message).toEqual({ text: "do safe file work" });
    const expectedRevision = revision("before\n");
    const initialOutput = [
      {
        id: "rsn-1",
        type: "reasoning",
        encrypted_content: "opaque-not-for-reinterpretation",
        provider_extension: { nested: ["kept", 4] },
      },
      functionCall("item-read-1", "call-read-1", "read", '{"path":"allowed/notes.txt"}'),
      functionCall(
        "item-edit-1",
        "call-edit-1",
        "edit",
        JSON.stringify({ path: "allowed/notes.txt", expectedRevision, replacement: "after\n" }),
      ),
    ];
    const initialInput: ControlValue[] = [{ role: "user", content: "do safe file work" }];
    const continuationInput: ControlValue[] = [
      ...initialInput,
      ...initialOutput,
      {
        type: "function_call_output",
        call_id: "call-read-1",
        output: JSON.stringify({
          status: "completed",
          operation: "read",
          text: "before\n",
          revision: expectedRevision,
        }),
      },
      {
        type: "function_call_output",
        call_id: "call-edit-1",
        output: JSON.stringify({
          status: "completed",
          operation: "edit",
          revision: revision("after\n"),
        }),
      },
    ];
    const finalOutput = [messageItem("message-final-1", "Edited the approved file.")];
    const sent: { readonly url: string | URL | Request; readonly init: RequestInit | undefined }[] =
      [];
    const providerSelection = {
      accountId: "account-synthetic-1",
      apiKey: "synthetic-key-never-returned",
      model: "synthetic-model-1",
    };
    const changedSelection = { ...providerSelection };
    const fetcher: typeof fetch = async (url, init) => {
      sent.push({ url, init });
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer synthetic-key-never-returned",
      );
      const body = requestBody(init);
      expect(body["model"]).toBe("synthetic-model-1");
      const initialRequest = sent.length === 1;
      const requestId = initialRequest
        ? "__sypi_file_turn_provider_initial__"
        : "__sypi_file_turn_provider_continuation__";
      expect(await intentOf(journal as Journal, admitted.admission.scope, requestId)).toMatchObject(
        {
          recovery: "outcome-unknown",
          outcome: null,
        },
      );
      const input = body["input"];
      expect(Array.isArray(input)).toBe(true);
      if (!Array.isArray(input)) throw new Error("Responses request omitted its input");
      const expected = initialRequest ? initialInput : continuationInput;
      expect(input.map(parseResponsesToolOutput)).toEqual(expected.map(parseResponsesToolOutput));
      const tools = body["tools"] as readonly Record<string, unknown>[];
      expect(tools.map((tool) => tool["name"])).toEqual([
        "read",
        "edit",
        "search",
        "workspace_search",
        "glob",
        "todo",
        "har",
      ]);
      expect(tools.every((tool) => tool["strict"] === true)).toBe(true);
      return syntheticResponse(
        initialRequest ? "response-first-1" : "response-second-1",
        initialRequest ? initialOutput : finalOutput,
      );
    };

    const turnPromise = runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(journal, admitted),
      selection: changedSelection,
      journal,
      fetcher,
    });
    changedSelection.accountId = "mutated-account";
    changedSelection.apiKey = "mutated-key";
    changedSelection.model = "mutated-model";
    const turn = await turnPromise;
    expect(turn).toMatchObject({ status: "completed", text: "Edited the approved file." });
    if (turn.status !== "completed") throw new Error("synthetic provider turn did not complete");
    expect(turn.toolResults).toMatchObject([
      {
        callId: "call-read-1",
        result: { status: "completed", operation: "read", text: "before\n" },
      },
      { callId: "call-edit-1", result: { status: "completed", operation: "edit" } },
    ]);
    expect(turn.responses[0]?.events.at(-1)?.payload["response"]).toMatchObject({
      provider_extension: { opaque: ["preserve", 17] },
    });
    expect(sent).toHaveLength(2);
    expect(sent.every((request) => request.url === "https://api.openai.com/v1/responses")).toBe(
      true,
    );
    expect(readFileSync(file, "utf8")).toBe("after\n");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      callId: "call-edit-1",
      journalScope: admitted.admission.scope,
      execution: { profileId: "profile-a" },
    });
    const beforeDuplicate = await journal.lastSequence();
    const duplicateSubmission = await submit(submitFrame("submission-main", "do safe file work"));
    if (!duplicateSubmission.admitted) throw new Error("duplicate submission lost its admission");
    expect(duplicateSubmission.admitted).toBe(admitted);
    const duplicateTurn = runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(journal, duplicateSubmission.admitted),
      selection: providerSelection,
      journal,
      fetcher,
    });
    expect(duplicateTurn).toBe(turnPromise);
    expect(await journal.lastSequence()).toBe(beforeDuplicate);
    expect(sent).toHaveLength(2);
    expect(approvals).toHaveLength(1);

    const deniedAdmission = await admit("submission-denied", "check workspace access");
    const deniedOutput = [
      functionCall("item-denied", "call-denied", "read", '{"path":"private.txt"}'),
      functionCall("item-control", "call-control", "read", '{"path":"allowed/notes.txt"}'),
    ];
    const deniedCalls: string[] = [];
    const deniedTurn = await runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(journal, deniedAdmission),
      selection: providerSelection,
      journal,
      fetcher: async (_url, init) => {
        deniedCalls.push(JSON.stringify(requestBody(init)["input"]));
        return deniedCalls.length === 1
          ? syntheticResponse("response-denied-first", deniedOutput)
          : syntheticResponse("response-denied-second", [
              messageItem("message-denied-final", "Access checked."),
            ]);
      },
    });
    expect(deniedTurn).toMatchObject({ status: "completed", text: "Access checked." });
    expect(deniedTurn.toolResults).toMatchObject([
      { callId: "call-denied", result: { status: "denied", reason: "policy" } },
      {
        callId: "call-control",
        result: { status: "completed", operation: "read", text: "after\n" },
      },
    ]);
    const deniedReceipt = await journal.readSubmission(deniedAdmission.admission.scope);
    expect(deniedReceipt?.effects.map((effect) => effect.effectId)).toContain("call-control");
    expect(deniedReceipt?.effects.map((effect) => effect.effectId)).not.toContain("call-denied");

    const unchangedFile = readFileSync(file, "utf8");
    const approvalsBeforeInvalidBatches = approvals.length;
    const rejectBatchBeforeEffects = async (
      sequenceId: string,
      responseId: string,
      invalidCall: ControlObject,
    ) => {
      const invalidAdmission = await admit(
        sequenceId,
        "reject the invalid batch before effects",
        `invalid-batch-${sequenceId}`,
      );
      const validEdit = functionCall(
        `item-valid-${sequenceId}`,
        `call-valid-${sequenceId}`,
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision: revision(unchangedFile),
          replacement: "must not be written\n",
        }),
      );
      const invalidTurn = await runAdmittedResponsesFileTurn({
        admitted: await startAdmitted(openedJournal, invalidAdmission),
        selection: providerSelection,
        journal: openedJournal,
        fetcher: async () => syntheticResponse(responseId, [validEdit, invalidCall]),
      });
      expect(invalidTurn).toMatchObject({
        status: "invalid-tool-batch",
        reason: "malformed-call",
      });
      expect(approvals).toHaveLength(approvalsBeforeInvalidBatches);
      expect(readFileSync(file, "utf8")).toBe(unchangedFile);
      expect(
        (await openedJournal.readSubmission(invalidAdmission.admission.scope))?.effects.map(
          (effect) => effect.effectId,
        ),
      ).toEqual(["__sypi_file_turn_provider_initial__"]);
    };
    await rejectBatchBeforeEffects(
      "submission-malformed-path",
      "response-malformed-path",
      functionCall(
        "item-malformed-path",
        "call-malformed-path",
        "read",
        '{"path":"../private.txt"}',
      ),
    );
    await rejectBatchBeforeEffects(
      "submission-malformed-replacement",
      "response-malformed-replacement",
      functionCall(
        "item-malformed-replacement",
        "call-malformed-replacement",
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision: revision(unchangedFile),
          replacement: "x".repeat(MAX_FILE_READ_BYTES + 1),
        }),
      ),
    );

    const moreAdmission = await admit("submission-more", "stop after one continuation");
    const moreTurn = await runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(journal, moreAdmission),
      selection: providerSelection,
      journal,
      fetcher: async (_url, init) => {
        const count = sent.push({ url: "synthetic", init });
        return count === 3
          ? syntheticResponse("response-more-first", [
              functionCall(
                "item-more-read",
                "call-more-read",
                "read",
                '{"path":"allowed/notes.txt"}',
              ),
            ])
          : syntheticResponse("response-more-second", [
              functionCall(
                "item-more-second",
                "call-more-second",
                "read",
                '{"path":"allowed/notes.txt"}',
              ),
            ]);
      },
    });
    expect(moreTurn.status).toBe("continuation-required");
    expect(
      (await journal.readSubmission(moreAdmission.admission.scope))?.effects.map(
        (effect) => effect.effectId,
      ),
    ).not.toContain("call-more-second");

    const unknownAdmission = await admit(
      "submission-unknown",
      "reconcile ambiguous provider delivery",
      "session-bounded-unknown",
    );
    let unknownFetches = 0;
    const unknownFetcher: typeof fetch = async () => {
      unknownFetches++;
      throw new Error("synthetic connection lost after send");
    };
    const unknownPromise = runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(journal, unknownAdmission),
      selection: providerSelection,
      journal,
      fetcher: unknownFetcher,
    });
    await expect(unknownPromise).resolves.toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    const repeatedUnknown = runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(journal, unknownAdmission),
      selection: providerSelection,
      journal,
      fetcher: unknownFetcher,
    });
    expect(repeatedUnknown).toBe(unknownPromise);
    expect(unknownFetches).toBe(1);
    await expect(
      intentOf(journal, unknownAdmission.admission.scope, "__sypi_file_turn_provider_initial__"),
    ).resolves.toMatchObject({
      outcome: null,
      recovery: "outcome-unknown",
    });

    const beforeUnknownEdit = readFileSync(file, "utf8");
    const uncertainJournal: OpenJournal = {
      ...openedJournal,
      build: openedJournal.build,
      conversation: openedJournal.conversation,
      admit: (input) => openedJournal.admit(input),
      recordIntent: (scope, effectId, operation) =>
        openedJournal.recordIntent(scope, effectId, operation),
      recordResult: (scope, effectId, outcome) => {
        if (effectId === "call-uncertain-edit" && outcome === "completed") {
          throw new Error("synthetic lost result receipt");
        }
        return openedJournal.recordResult(scope, effectId, outcome);
      },
      readSubmission: (scope) => openedJournal.readSubmission(scope),
      discoverSubmissions: async () => {
        throw new Error("unexpected journal discovery");
      },
      lastSequence: () => openedJournal.lastSequence(),
      close: () => openedJournal.close(),
    };
    const uncertainAdmission = await admitWithJournal(
      submitFrame,
      "submission-uncertain-edit",
      "retain edit with a missing receipt",
      uncertainJournal,
      owner,
      workspace,
    );
    const uncertainOutput = [
      functionCall(
        "item-uncertain-read",
        "call-uncertain-read",
        "read",
        '{"path":"allowed/notes.txt"}',
      ),
      functionCall(
        "item-uncertain-edit",
        "call-uncertain-edit",
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision: revision(beforeUnknownEdit),
          replacement: "uncertain effect\n",
        }),
      ),
    ];
    let uncertainFetches = 0;
    const uncertainFetch: typeof fetch = async () => {
      uncertainFetches++;
      return syntheticResponse("response-uncertain", uncertainOutput);
    };
    const uncertainPromise = runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(uncertainJournal, uncertainAdmission),
      selection: providerSelection,
      journal: uncertainJournal,
      fetcher: uncertainFetch,
    });
    const uncertainTurn = await uncertainPromise;
    expect(uncertainTurn).toMatchObject({
      status: "reconciliation-required",
      reason: "tool-outcome",
    });
    expect(uncertainTurn.toolResults).toMatchObject([
      { callId: "call-uncertain-read", result: { status: "completed", operation: "read" } },
      {
        callId: "call-uncertain-edit",
        result: { status: "reconcile", reason: "result-unavailable" },
      },
    ]);
    expect(readFileSync(file, "utf8")).toBe("uncertain effect\n");
    const uncertainReceipt = await journal.readSubmission(uncertainAdmission.admission.scope);
    expect(
      uncertainReceipt?.effects.find((effect) => effect.effectId === "call-uncertain-read"),
    ).toMatchObject({ outcome: "completed", recovery: "completed" });
    expect(
      uncertainReceipt?.effects.find((effect) => effect.effectId === "call-uncertain-edit"),
    ).toMatchObject({ outcome: null, recovery: "outcome-unknown" });
    const repeatedUncertain = runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(uncertainJournal, uncertainAdmission),
      selection: providerSelection,
      journal: uncertainJournal,
      fetcher: uncertainFetch,
    });
    expect(repeatedUncertain).toBe(uncertainPromise);
    await repeatedUncertain;
    expect(uncertainFetches).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("uncertain effect\n");
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("admitted file writes require scoped approval and unchanged targets", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-file-writes-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const existingFile = join(allowed, "existing.txt");
  const replacementFile = join(allowed, "replace.txt");
  const staleFile = join(allowed, "stale.txt");
  const newFile = join(allowed, "created.txt");
  const unknownFile = join(allowed, "unknown.txt");
  const wrongFile = join(allowed, "wrong-approval.txt");
  const wrongClaimFile = join(allowed, "claimed-principal.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(existingFile, "leave this file\n");
    writeFileSync(replacementFile, "before replace\n");
    writeFileSync(staleFile, "before stale approval\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const journalWithUnknownWrite = new Proxy(openedJournal, {
      get(target, property) {
        if (property === "recordResult") {
          return async (
            scope: JournalScope,
            effectId: string,
            outcome: Parameters<Journal["recordResult"]>[2],
          ) => {
            if (effectId === "call-write-unknown" && outcome === "completed") {
              throw new Error("controlled missing write receipt");
            }
            return target.recordResult(scope, effectId, outcome);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as OpenJournal;

    const approvals: ManagedFileWriteApprovalRequest[] = [];
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async (request) => {
        approvals.push(request);
        if (request.callId === "call-write-stale") writeFileSync(staleFile, "external change\n");
        return {
          approvalId: `approval-${request.callId}`,
          approvalBinding:
            request.callId === "call-write-wrong"
              ? `sha256:${"0".repeat(64)}`
              : request.approvalBinding,
        };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "write-only", directory: "allowed", operations: ["write"] }],
      },
      owner,
      profiles: profiles(),
      journal: journalWithUnknownWrite,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-write", execution },
    });
    const submitted = await submit(submitFrame("submission-file-writes", "write these files"));
    expect(submissionStatus(submitted.response)).toBe("admitted");
    const admitted = submitted.admitted;
    if (!admitted) throw new Error("write turn did not retain its admission");

    const existingRevision = revision("before replace\n");
    const staleRevision = revision("before stale approval\n");
    const writeCall = (
      itemId: string,
      callId: string,
      path: string,
      mode: "create" | "replace",
      expectedRevision: string,
      content: string,
    ) =>
      functionCall(
        itemId,
        callId,
        "write",
        JSON.stringify({ path, mode, expectedRevision, content }),
      );
    const calls = [
      writeCall(
        "item-existing-create",
        "call-existing-create",
        "allowed/existing.txt",
        "create",
        "target-absent",
        "must not replace\n",
      ),
      writeCall(
        "item-write-create",
        "call-write-create",
        "allowed/created.txt",
        "create",
        "target-absent",
        "created once\n",
      ),
      writeCall(
        "item-write-replace",
        "call-write-replace",
        "allowed/replace.txt",
        "replace",
        existingRevision,
        "replaced with consent\n",
      ),
      writeCall(
        "item-write-stale",
        "call-write-stale",
        "allowed/stale.txt",
        "replace",
        staleRevision,
        "stale approval must not apply\n",
      ),
      writeCall(
        "item-write-wrong",
        "call-write-wrong",
        "allowed/wrong-approval.txt",
        "create",
        "target-absent",
        "wrong approval target\n",
      ),
      writeCall(
        "item-write-unknown",
        "call-write-unknown",
        "allowed/unknown.txt",
        "create",
        "target-absent",
        "effect receipt unavailable\n",
      ),
    ];
    let providerRequests = 0;
    const selection = {
      accountId: "account-file-write",
      apiKey: "synthetic-write-key",
      model: "synthetic-write-model",
    };
    const fetcher: typeof fetch = async (_url, init) => {
      providerRequests += 1;
      const body = requestBody(init);
      const toolNames = (body["tools"] as readonly Record<string, unknown>[]).map(
        (tool) => tool["name"],
      );
      expect(toolNames).toContain("write");
      expect(toolNames).toEqual([
        "read",
        "edit",
        "write",
        "search",
        "workspace_search",
        "glob",
        "todo",
        "har",
      ]);
      return syntheticResponse("response-file-write", calls);
    };

    const turnPromise = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journalWithUnknownWrite, admitted),
      selection,
      journal: journalWithUnknownWrite,
      maxModelRequests: 2,
      fetcher,
    });
    const turn = await turnPromise;
    expect(turn).toMatchObject({ status: "reconciliation-required", reason: "tool-outcome" });
    expect(turn.toolResults).toMatchObject([
      { callId: "call-existing-create", result: { status: "denied", reason: "exists" } },
      {
        callId: "call-write-create",
        result: { status: "completed", operation: "write", mode: "create" },
      },
      {
        callId: "call-write-replace",
        result: { status: "completed", operation: "write", mode: "replace" },
      },
      { callId: "call-write-stale", result: { status: "stale" } },
      { callId: "call-write-wrong", result: { status: "denied", reason: "approval" } },
      { callId: "call-write-unknown", result: { status: "reconcile" } },
    ]);
    expect(readFileSync(existingFile, "utf8")).toBe("leave this file\n");
    expect(readFileSync(newFile, "utf8")).toBe("created once\n");
    expect(readFileSync(replacementFile, "utf8")).toBe("replaced with consent\n");
    expect(readFileSync(staleFile, "utf8")).toBe("external change\n");
    expect(() => readFileSync(wrongFile)).toThrow("ENOENT");
    expect(readFileSync(unknownFile, "utf8")).toBe("effect receipt unavailable\n");
    expect(approvals.map((request) => request.callId)).toEqual([
      "call-write-create",
      "call-write-replace",
      "call-write-stale",
      "call-write-wrong",
      "call-write-unknown",
    ]);
    expect(approvals[0]).toMatchObject({
      operation: "create",
      expectedRevision: null,
      path: "allowed/created.txt",
      replacement: "created once\n",
      journalScope: admitted.admission.scope,
      execution: admitted.execution,
    });
    expect(approvals[1]).toMatchObject({
      operation: "replace",
      expectedRevision: existingRevision,
      path: "allowed/replace.txt",
      replacement: "replaced with consent\n",
      resourceIdentity: { device: expect.any(String), inode: expect.any(String) },
      journalScope: admitted.admission.scope,
      execution: admitted.execution,
    });

    const repeatedTurn = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journalWithUnknownWrite, admitted),
      selection,
      journal: journalWithUnknownWrite,
      maxModelRequests: 2,
      fetcher,
    });
    expect(repeatedTurn).toBe(turnPromise);
    expect(await repeatedTurn).toBe(turn);
    expect(providerRequests).toBe(1);
    const retryUnknown = admitted.tools.write;
    if (!retryUnknown) throw new Error("approved write tool is not available for its grant");
    await expect(
      retryUnknown({
        callId: "call-write-unknown",
        path: "allowed/unknown.txt",
        mode: "create",
        expectedRevision: null,
        content: "effect receipt unavailable\n",
      }),
    ).resolves.toMatchObject({ status: "reconcile" });
    expect(approvals).toHaveLength(5);
    expect(readFileSync(unknownFile, "utf8")).toBe("effect receipt unavailable\n");

    const selfClaimSubmit = createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-self-approval" },
        clientId: "client-write",
        execution,
      },
    });
    const selfClaimed = await selfClaimSubmit(
      submitFrame(
        "submission-self-approval",
        "self approval",
        "session-self-approval",
        "client-write",
      ),
    );
    if (!selfClaimed.admitted) throw new Error("self-approval probe was not admitted");
    const selfClaim = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journalWithUnknownWrite, selfClaimed.admitted),
      selection,
      journal: journalWithUnknownWrite,
      maxModelRequests: 1,
      fetcher: async () =>
        syntheticResponse("response-self-approval", [
          functionCall(
            "item-self-approval",
            "call-self-approval",
            "write",
            JSON.stringify({
              path: "allowed/claimed-principal.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "must not use model supplied approval",
              approved: true,
              principal: "plugin",
            }),
          ),
        ]),
    });
    expect(await selfClaim).toMatchObject({
      status: "invalid-tool-batch",
      reason: "malformed-call",
    });
    expect(approvals).toHaveLength(5);
    expect(() => readFileSync(wrongClaimFile)).toThrow("ENOENT");

    const readEditOnlyApprovals: string[] = [];
    const readEditOnlyOwner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async (request) => {
        readEditOnlyApprovals.push(request.callId);
        return { approvalId: request.callId, approvalBinding: request.approvalBinding };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const readEditOnlyRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [
          { id: "read-only", directory: "allowed", operations: ["read"] },
          { id: "edit-only", directory: "allowed", operations: ["edit"] },
        ],
      },
      owner: readEditOnlyOwner,
      profiles: profiles(),
      journal: journalWithUnknownWrite,
    });
    const readEditSubmit = createClientSubmitHandler({
      runtime: readEditOnlyRuntime,
      trusted: {
        identity: { ...identity, sessionId: "session-read-edit-only" },
        clientId: "client-read-edit",
        execution,
      },
    });
    const readEditAdmission = await readEditSubmit(
      submitFrame(
        "submission-read-edit-only",
        "write must stay unavailable",
        "session-read-edit-only",
        "client-read-edit",
      ),
    );
    if (!readEditAdmission.admitted) throw new Error("read/edit-only probe was not admitted");
    const readEditTurn = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journalWithUnknownWrite, readEditAdmission.admitted),
      selection,
      journal: journalWithUnknownWrite,
      maxModelRequests: 1,
      fetcher: async () =>
        syntheticResponse("response-read-edit-only", [
          functionCall(
            "item-read-edit-only",
            "call-read-edit-only",
            "write",
            JSON.stringify({
              path: "allowed/created.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "read and edit grants do not authorize writes",
            }),
          ),
        ]),
    });
    expect(readEditTurn).toMatchObject({
      status: "invalid-tool-batch",
      reason: "unsupported-tool",
    });
    expect(readEditOnlyApprovals).toEqual([]);
    expect(readFileSync(newFile, "utf8")).toBe("created once\n");
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

/** Whether the temporary filesystem folds case, so `Note.txt` and `note.txt` name one file. */
function caseInsensitiveTemporary(): boolean {
  const probe = mkdtempSync(join(realpathSync(tmpdir()), "sypi-case-probe-"));
  try {
    writeFileSync(join(probe, "Probe"), "");
    const upper = lstatSync(join(probe, "Probe"), { bigint: true });
    const lower = lstatSync(join(probe, "probe"), { bigint: true, throwIfNoEntry: false });
    return lower !== undefined && upper.dev === lower.dev && upper.ino === lower.ino;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

// Two spellings of one file can only race on a case-insensitive filesystem (macOS, Windows).
it.runIf(caseInsensitiveTemporary())(
  "a write to a case alias waits for the first approval and is then stale",
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-alias-writes-"));
    const workspace = join(temporary, "workspace");
    const allowed = join(workspace, "allowed");
    const aliasFile = join(allowed, "Note.txt");
    const caseAliasFile = join(allowed, "note.txt");
    let journal: OpenJournal | undefined;
    try {
      mkdirSync(allowed, { recursive: true });
      writeFileSync(aliasFile, "before alias\n");
      const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
      journal = openedJournal;

      const aliasApprovals: ManagedFileWriteApprovalRequest[] = [];
      let aliasApprovalRequest: ManagedFileWriteApprovalRequest | undefined;
      let signalAliasApproval!: () => void;
      let releaseAliasApproval!: (approval: ManagedFileWriteApproval | undefined) => void;
      const aliasApprovalEntered = new Promise<void>((resolve) => (signalAliasApproval = resolve));
      const aliasApprovalDecision = new Promise<ManagedFileWriteApproval | undefined>(
        (resolve) => (releaseAliasApproval = resolve),
      );
      const owner: ManagedFileOwnerPort = {
        requestEdit: async () => undefined,
        requestWrite: async (request) => {
          aliasApprovals.push(request);
          if (request.callId === "call-write-alias-first") {
            aliasApprovalRequest = request;
            signalAliasApproval();
            return aliasApprovalDecision;
          }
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
          grants: [{ id: "write-only", directory: "allowed", operations: ["write"] }],
        },
        owner,
        profiles: profiles(),
        journal: openedJournal,
      });
      const aliasSubmit = createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: "session-write-alias" },
          clientId: "client-write",
          execution,
        },
      });
      const aliasSubmitted = await aliasSubmit(
        submitFrame(
          "submission-write-alias",
          "replace the aliased target",
          "session-write-alias",
          "client-write",
        ),
      );
      if (!aliasSubmitted.admitted) throw new Error("alias race probe was not admitted");
      await startAdmitted(openedJournal, aliasSubmitted.admitted);
      const aliasWrite = aliasSubmitted.admitted.tools.write;
      if (!aliasWrite) throw new Error("alias probe did not receive its write grant");
      const aliasRevision = revision("before alias\n");
      const firstAliasWrite = aliasWrite({
        callId: "call-write-alias-first",
        path: "allowed/Note.txt",
        mode: "replace",
        expectedRevision: aliasRevision,
        content: "first alias replacement\n",
      });
      await aliasApprovalEntered;
      if (!aliasApprovalRequest) throw new Error("first alias approval omitted its target");

      const secondAliasApprovals: ManagedFileWriteApprovalRequest[] = [];
      let aliasRevocationChecks = 0;
      let secondAliasEnteredLock = false;
      let signalSecondAliasIdentity!: () => void;
      const secondAliasIdentityCaptured = new Promise<void>(
        (resolve) => (signalSecondAliasIdentity = resolve),
      );
      const secondAliasOwner: ManagedFileOwnerPort = {
        requestEdit: async () => undefined,
        requestWrite: async (request) => {
          secondAliasApprovals.push(request);
          return { approvalId: "approval-alias-second", approvalBinding: request.approvalBinding };
        },
        isRevoked: () => {
          aliasRevocationChecks += 1;
          if (aliasRevocationChecks === 2) signalSecondAliasIdentity();
          if (aliasRevocationChecks === 3) secondAliasEnteredLock = true;
          return false;
        },
        isRevokedNow: () => false,
      };
      const secondAliasRuntime = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        policy: {
          grants: [{ id: "write-only", directory: "allowed", operations: ["write"] }],
        },
        owner: secondAliasOwner,
        profiles: profiles(),
        journal: openedJournal,
      });
      const secondAliasSubmit = createClientSubmitHandler({
        runtime: secondAliasRuntime,
        trusted: {
          identity: { ...identity, sessionId: "session-write-alias-second" },
          clientId: "client-write-alias-second",
          execution,
        },
      });
      const secondAliasSubmitted = await secondAliasSubmit(
        submitFrame(
          "submission-write-alias-second",
          "replace the stale alias",
          "session-write-alias-second",
          "client-write-alias-second",
        ),
      );
      if (!secondAliasSubmitted.admitted) throw new Error("second alias probe was not admitted");
      await startAdmitted(openedJournal, secondAliasSubmitted.admitted);
      const secondAliasTool = secondAliasSubmitted.admitted.tools.write;
      if (!secondAliasTool) throw new Error("second alias probe did not receive its write grant");
      const secondAliasWrite = secondAliasTool({
        callId: "call-write-alias-second",
        path: "allowed/note.txt",
        mode: "replace",
        expectedRevision: aliasRevision,
        content: "stale alias replacement\n",
      });
      await secondAliasIdentityCaptured;
      await new Promise<void>((resolve) => setImmediate(resolve));
      const secondEnteredBeforeRelease = secondAliasEnteredLock;
      const secondApprovalCountBeforeRelease = secondAliasApprovals.length;
      releaseAliasApproval({
        approvalId: "approval-call-write-alias-first",
        approvalBinding: aliasApprovalRequest.approvalBinding,
      });
      const [firstAliasResult, secondAliasResult] = await Promise.all([
        firstAliasWrite,
        secondAliasWrite,
      ]);
      expect(aliasApprovals).toHaveLength(1);
      expect(secondEnteredBeforeRelease).toBe(false);
      expect(secondApprovalCountBeforeRelease).toBe(0);
      expect(firstAliasResult).toMatchObject({ status: "completed", operation: "write" });
      expect(secondAliasResult).toMatchObject({ status: "stale" });
      expect(secondAliasEnteredLock).toBe(true);
      expect(secondAliasApprovals).toEqual([]);
      expect(aliasApprovals).toHaveLength(1);
      expect(aliasApprovals[0]).toMatchObject({
        callId: "call-write-alias-first",
        path: "allowed/Note.txt",
        expectedRevision: aliasRevision,
        replacement: "first alias replacement\n",
      });
      expect(readFileSync(aliasFile, "utf8")).toBe("first alias replacement\n");
      expect(readFileSync(caseAliasFile, "utf8")).toBe("first alias replacement\n");
    } finally {
      await journal?.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

it("admitted Responses loops preserve tool pairs across multiple rounds", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-responses-loop-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "before\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;

    const capturedProviderIntents: {
      readonly effectId: string;
      readonly operation: ControlValue;
    }[] = [];
    const observedJournal: OpenJournal = {
      ...openedJournal,
      build: openedJournal.build,
      conversation: openedJournal.conversation,
      admit: (input) => openedJournal.admit(input),
      recordIntent: (scope, effectId, operation) => {
        if (effectId.startsWith("__sypi_file_loop_provider_round_")) {
          capturedProviderIntents.push({ effectId, operation });
        }
        return openedJournal.recordIntent(scope, effectId, operation);
      },
      recordResult: (scope, effectId, outcome) =>
        openedJournal.recordResult(scope, effectId, outcome),
      readSubmission: (scope) => openedJournal.readSubmission(scope),
      discoverSubmissions: async () => {
        throw new Error("unexpected journal discovery");
      },
      lastSequence: () => openedJournal.lastSequence(),
      close: () => openedJournal.close(),
    };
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
      journal: observedJournal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-loop", execution },
    });
    const admit = async (sequenceId: string, text: string, sessionId = identity.sessionId) => {
      const submitted = await (
        sessionId === identity.sessionId
          ? submit
          : createClientSubmitHandler({
              runtime,
              trusted: {
                identity: { ...identity, sessionId },
                clientId: "client-loop",
                execution,
              },
            })
      )(submitFrame(sequenceId, text, sessionId));
      expect(submissionStatus(submitted.response)).toBe("admitted");
      if (!submitted.admitted) throw new Error("client handler did not retain admission");
      return submitted.admitted;
    };
    const selection = {
      accountId: "account-loop-1",
      apiKey: "synthetic-loop-key",
      model: "synthetic-loop-model",
    };

    const admitted = await admit("loop-main", "read then edit the approved file");
    const expectedRevision = revision("before\n");
    const nextRevision = revision("after-loop\n");
    const originalInput: ControlValue[] = [
      { role: "user", content: "read then edit the approved file" },
    ];
    const firstOutput = [
      {
        id: "reasoning-loop-1",
        type: "reasoning",
        encrypted_content: "opaque-round-one",
        provider_extension: { nested: ["preserve", 41] },
      },
      functionCall("item-loop-read", "call-loop-read", "read", '{"path":"allowed/notes.txt"}'),
    ];
    const secondOutput = [
      {
        id: "reasoning-loop-2",
        type: "reasoning",
        encrypted_content: "opaque-round-two",
        provider_extension: { nested: ["also-preserve", 42] },
      },
      functionCall(
        "item-loop-edit",
        "call-loop-edit",
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision,
          replacement: "after-loop\n",
        }),
      ),
    ];
    const thirdOutput = [messageItem("message-loop-final", "The approved edit is complete.")];
    const readOutput = {
      type: "function_call_output",
      call_id: "call-loop-read",
      output: JSON.stringify({
        status: "completed",
        operation: "read",
        text: "before\n",
        revision: expectedRevision,
      }),
    };
    const editOutput = {
      type: "function_call_output",
      call_id: "call-loop-edit",
      output: JSON.stringify({
        status: "completed",
        operation: "edit",
        revision: nextRevision,
      }),
    };
    const roundInputs = [
      originalInput,
      [...originalInput, ...firstOutput, readOutput],
      [...originalInput, ...firstOutput, readOutput, ...secondOutput, editOutput],
    ];
    const roundIds = [
      "__sypi_file_loop_provider_round_1__",
      "__sypi_file_loop_provider_round_2__",
      "__sypi_file_loop_provider_round_3__",
    ];
    const outputs = [firstOutput, secondOutput, thirdOutput];
    const providerRequests: {
      readonly body: Record<string, unknown>;
      readonly authorization: string | null;
    }[] = [];
    const mutableSelection = { ...selection };
    const fetcher: typeof fetch = async (url, init) => {
      const roundIndex = providerRequests.length;
      const expectedInput = roundInputs[roundIndex];
      const requestId = roundIds[roundIndex];
      const output = outputs[roundIndex];
      if (!expectedInput || !requestId || !output) {
        throw new Error("synthetic provider loop exceeded its three responses");
      }
      expect(url).toBe("https://api.openai.com/v1/responses");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-loop-key");
      const body = requestBody(init);
      providerRequests.push({
        body,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      expect(body["model"]).toBe("synthetic-loop-model");
      const actualInput = body["input"];
      expect(Array.isArray(actualInput)).toBe(true);
      if (!Array.isArray(actualInput)) throw new Error("Responses request omitted its input");
      expect(actualInput.map(parseResponsesToolOutput)).toEqual(
        expectedInput.map(parseResponsesToolOutput),
      );
      const tools = body["tools"] as readonly Record<string, unknown>[];
      expect(tools.map((tool) => tool["name"])).toEqual([
        "read",
        "edit",
        "search",
        "workspace_search",
        "glob",
        "todo",
        "har",
      ]);
      expect(tools.every((tool) => tool["strict"] === true)).toBe(true);
      expect(await intentOf(openedJournal, admitted.admission.scope, requestId)).toMatchObject({
        outcome: null,
        recovery: "outcome-unknown",
      });
      return syntheticResponse(`response-loop-${roundIndex + 1}`, output);
    };
    const loopInput = {
      admitted: await startAdmitted(observedJournal, admitted),
      selection: mutableSelection,
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher,
    };
    const turnPromise = runAdmittedResponsesFileLoop(loopInput);
    mutableSelection.accountId = "changed-account";
    mutableSelection.apiKey = "changed-key";
    mutableSelection.model = "changed-model";
    loopInput.maxModelRequests = 1;

    const turn = await turnPromise;
    expect(turn).toMatchObject({ status: "completed", text: "The approved edit is complete." });
    if (turn.status !== "completed") throw new Error("synthetic model loop did not complete");
    expect(turn.responses).toHaveLength(3);
    expect(turn.toolResults).toMatchObject([
      { callId: "call-loop-read", result: { status: "completed", operation: "read" } },
      { callId: "call-loop-edit", result: { status: "completed", operation: "edit" } },
    ]);
    expect(turn.responses[0]?.events.at(-1)?.payload["response"]).toMatchObject({
      output: firstOutput,
    });
    expect(turn.responses[1]?.events.at(-1)?.payload["response"]).toMatchObject({
      output: secondOutput,
    });
    expect(providerRequests).toHaveLength(3);
    expect(providerRequests.map(({ authorization }) => authorization)).toEqual([
      "Bearer synthetic-loop-key",
      "Bearer synthetic-loop-key",
      "Bearer synthetic-loop-key",
    ]);
    expect(readFileSync(file, "utf8")).toBe("after-loop\n");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      callId: "call-loop-edit",
      journalScope: admitted.admission.scope,
    });
    expect(admitted.admission.message).toEqual({ text: "read then edit the approved file" });
    const mainReceipt = await openedJournal.readSubmission(admitted.admission.scope);
    expect(
      mainReceipt?.effects
        .map((effect) => effect.effectId)
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(
      [
        "__sypi_file_loop_provider_round_1__",
        "call-loop-read",
        "__sypi_file_loop_provider_round_2__",
        "call-loop-edit",
        "__sypi_file_loop_provider_round_3__",
      ].toSorted((left, right) => left.localeCompare(right)),
    );
    // test-lint-allow vacuous-universal: roundIds is a fixed literal list.
    for (const [index, roundId] of roundIds.entries()) {
      const intent = capturedProviderIntents.find((candidate) => candidate.effectId === roundId);
      expect(intent?.operation).toMatchObject({
        kind: "responses-file-turn",
        phase: "loop-round",
        accountId: selection.accountId,
        model: selection.model,
      });
      expect(providerRequests[index]?.body["tools"]).toEqual(providerRequests[0]?.body["tools"]);
    }

    const beforeDuplicate = await openedJournal.lastSequence();
    expect(
      runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(observedJournal, admitted),
        selection,
        journal: observedJournal,
        maxModelRequests: 3,
        fetcher,
      }),
    ).toBe(turnPromise);
    expect(await openedJournal.lastSequence()).toBe(beforeDuplicate);
    expect(providerRequests).toHaveLength(3);
    const changedSelection = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, admitted),
      selection: { ...selection, model: "different-model" },
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher,
    });
    expect(changedSelection).toMatchObject({
      status: "reconciliation-required",
      responses: turn.responses,
      toolResults: turn.toolResults,
    });
    const changedMode = await runAdmittedResponsesFileTurn({
      admitted: await startAdmitted(observedJournal, admitted),
      selection,
      journal: observedJournal,
      fetcher,
    });
    expect(changedMode).toMatchObject({ status: "reconciliation-required" });
    const changedCeiling = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, admitted),
      selection,
      journal: observedJournal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(changedCeiling).toMatchObject({ status: "reconciliation-required" });
    expect(providerRequests).toHaveLength(3);
    expect(approvals).toHaveLength(1);

    type ScriptedReply = readonly ControlObject[] | (() => Response | Promise<Response>);
    const scriptedLoop = async (
      scriptedAdmission: NonNullable<Awaited<ReturnType<typeof admit>>>,
      replies: readonly ScriptedReply[],
      maxModelRequests = 4,
    ) => {
      let requests = 0;
      const scriptedFetcher: typeof fetch = async () => {
        const reply = replies[requests++];
        if (reply === undefined) throw new Error("synthetic provider script was exhausted");
        if (typeof reply === "function") return reply();
        return syntheticResponse(
          `response-${scriptedAdmission.admission.sequence}-${requests}`,
          reply,
        );
      };
      const promise = runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(observedJournal, scriptedAdmission),
        selection,
        journal: observedJournal,
        maxModelRequests,
        fetcher: scriptedFetcher,
      });
      return { promise, requests: () => requests };
    };

    const ceilingAdmission = await admit("loop-ceiling", "stop at the trusted request ceiling");
    const ceiling = await scriptedLoop(
      ceilingAdmission,
      [
        [
          functionCall(
            "item-ceiling-read",
            "call-ceiling-read",
            "read",
            '{"path":"allowed/notes.txt"}',
          ),
        ],
      ],
      1,
    );
    const ceilingPromise = ceiling.promise;
    const ceilingResult = await ceilingPromise;
    expect(ceilingResult).toMatchObject({ status: "continuation-required" });
    expect(ceilingResult.toolResults).toMatchObject([
      { callId: "call-ceiling-read", result: { status: "completed", operation: "read" } },
    ]);
    expect(ceiling.requests()).toBe(1);
    expect(
      runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(observedJournal, ceilingAdmission),
        selection,
        journal: observedJournal,
        maxModelRequests: 1,
        fetcher: async () => {
          throw new Error("completed ceiling duplicate must not send another request");
        },
      }),
    ).toBe(ceilingPromise);
    const raisedCeiling = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, ceilingAdmission),
      selection,
      journal: observedJournal,
      maxModelRequests: 2,
      fetcher: async () => {
        throw new Error("changing a ceiling must not replay an admitted turn");
      },
    });
    expect(raisedCeiling).toMatchObject({
      status: "reconciliation-required",
      responses: ceilingResult.responses,
      toolResults: ceilingResult.toolResults,
    });
    expect(ceiling.requests()).toBe(1);

    const unknownAdmission = await admit(
      "loop-unknown",
      "keep prior reads after uncertainty",
      "session-loop-unknown",
    );
    const unknown = await scriptedLoop(unknownAdmission, [
      [
        functionCall(
          "item-unknown-read",
          "call-unknown-read",
          "read",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
      async () => {
        throw new Error("synthetic response delivery uncertainty");
      },
    ]);
    const unknownResult = await unknown.promise;
    expect(unknownResult).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    expect(unknownResult.toolResults).toMatchObject([
      { callId: "call-unknown-read", result: { status: "completed", operation: "read" } },
    ]);
    expect(await unknown.promise).toBe(unknownResult);
    expect(unknown.requests()).toBe(2);

    const failureAdmission = await admit(
      "loop-failed",
      "keep prior reads after provider failure",
      "session-loop-failed",
    );
    const failed = await scriptedLoop(failureAdmission, [
      [
        functionCall(
          "item-failure-read",
          "call-failure-read",
          "read",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
      async () => new Response("{}", { status: 400 }),
    ]);
    const failedResult = await failed.promise;
    expect(failedResult).toMatchObject({ status: "provider-failed" });
    expect(failedResult.toolResults).toMatchObject([
      { callId: "call-failure-read", result: { status: "completed", operation: "read" } },
    ]);
    expect(await failed.promise).toBe(failedResult);
    expect(failed.requests()).toBe(2);

    const duplicateCallAdmission = await admit(
      "loop-duplicate-call",
      "reject a reused call id",
      "session-loop-duplicate-call",
    );
    const duplicateCall = await scriptedLoop(duplicateCallAdmission, [
      [
        functionCall(
          "item-duplicate-read",
          "call-reused-across-rounds",
          "read",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
      [
        functionCall(
          "item-duplicate-edit",
          "call-reused-across-rounds",
          "edit",
          JSON.stringify({
            path: "allowed/notes.txt",
            expectedRevision: revision("after-loop\n"),
            replacement: "must-not-be-applied\n",
          }),
        ),
      ],
    ]);
    const duplicateCallResult = await duplicateCall.promise;
    expect(duplicateCallResult).toMatchObject({
      status: "invalid-tool-batch",
      reason: "duplicate-call",
    });
    expect(duplicateCallResult.toolResults).toHaveLength(1);
    expect(duplicateCall.requests()).toBe(2);
    expect(approvals).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe("after-loop\n");

    const unsupportedAdmission = await admit(
      "loop-unsupported",
      "reject unsupported aliases",
      "session-loop-unsupported",
    );
    const unsupported = await scriptedLoop(unsupportedAdmission, [
      [
        functionCall(
          "item-unsupported-read",
          "call-unsupported-read",
          "read",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
      [
        functionCall(
          "item-valid-but-blocked-edit",
          "call-valid-but-blocked-edit",
          "edit",
          JSON.stringify({
            path: "allowed/notes.txt",
            expectedRevision: revision("after-loop\n"),
            replacement: "must-not-be-applied\n",
          }),
        ),
        functionCall(
          "item-unsupported-alias",
          "call-unsupported-alias",
          "read_file",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
    ]);
    expect(await unsupported.promise).toMatchObject({
      status: "invalid-tool-batch",
      reason: "unsupported-tool",
    });
    expect(unsupported.requests()).toBe(2);
    expect(approvals).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe("after-loop\n");

    const malformedAdmission = await admit(
      "loop-malformed",
      "reject invalid final arguments",
      "session-loop-malformed",
    );
    const malformed = await scriptedLoop(malformedAdmission, [
      [
        functionCall(
          "item-malformed-read",
          "call-malformed-read",
          "read",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
      [
        functionCall(
          "item-valid-before-malformed",
          "call-valid-before-malformed",
          "edit",
          JSON.stringify({
            path: "allowed/notes.txt",
            expectedRevision: revision("after-loop\n"),
            replacement: "must-not-be-applied\n",
          }),
        ),
        functionCall(
          "item-malformed-edit",
          "call-malformed-edit",
          "edit",
          '{"path":"allowed/notes.txt","replacement":"incomplete"}',
        ),
      ],
    ]);
    expect(await malformed.promise).toMatchObject({
      status: "invalid-tool-batch",
      reason: "malformed-call",
    });
    expect(malformed.requests()).toBe(2);
    expect(approvals).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe("after-loop\n");

    const reservedAdmission = await admit(
      "loop-reserved",
      "reject reserved model round ids",
      "session-loop-reserved",
    );
    const reserved = await scriptedLoop(reservedAdmission, [
      [
        functionCall(
          "item-reserved-read",
          "__sypi_file_loop_provider_round_2__",
          "read",
          '{"path":"allowed/notes.txt"}',
        ),
      ],
    ]);
    expect(await reserved.promise).toMatchObject({
      status: "invalid-tool-batch",
      reason: "duplicate-call",
    });
    expect(reserved.requests()).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("after-loop\n");
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("admitted file loops search authorized bounded ranges", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-file-search-loop-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  const privateFile = join(workspace, "private.txt");
  const originalsDirectory = join(temporary, "originals");
  const prefix = Buffer.from("header🙂:", "utf8");
  const rangeBytes = Buffer.from("🦊/λ/🦊", "utf8");
  const originalBytes = Buffer.concat([prefix, rangeBytes, Buffer.from(":tail", "utf8")]);
  const originalText = originalBytes.toString("utf8");
  const range = { offset: prefix.length, length: rangeBytes.length };
  const searchArguments = {
    path: "allowed/notes.txt",
    query: "🦊",
    range,
    maxResults: 1,
  };
  let journal: Journal | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, originalBytes);
    writeFileSync(privateFile, "private sentinel\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;

    const approvals: ManagedFileApprovalRequest[] = [];
    const revokedGrants = new Set<string>();
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        return { approvalId: `approval-${request.callId}` };
      },
      isRevoked: (grantId) => revokedGrants.has(grantId),
      isRevokedNow: (...grantIds) => grantIds.some((grantId) => revokedGrants.has(grantId)),
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "workspace-access", directory: "allowed", operations: ["read", "edit"] }],
      },
      owner,
      profiles: profiles(),
      journal: openedJournal,
      originalsDirectory,
    });
    const admit = async (sequenceId: string) => {
      const submit = createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: sequenceId },
          clientId: `client-${sequenceId}`,
          execution,
        },
      });
      const submitted = submitFrame(sequenceId, "search the allowed file", sequenceId);
      const result = await submit(submitted);
      expect(submissionStatus(result.response)).toBe("admitted");
      if (!result.admitted) throw new Error("client handler did not retain admission");
      return result.admitted;
    };
    const selection = {
      accountId: "account-search-loop",
      apiKey: "synthetic-search-key",
      model: "synthetic-search-model",
    };
    const runScripted = async (
      sequenceId: string,
      calls: readonly ControlObject[],
      options: {
        readonly beforeInitial?: () => void;
        readonly onRequest?: (count: number, body: Record<string, unknown>) => void;
      } = {},
    ) => {
      const admitted = await admit(sequenceId);
      let requests = 0;
      const turn = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(openedJournal, admitted),
        selection,
        journal: openedJournal,
        maxModelRequests: 3,
        fetcher: async (_url, init) => {
          requests += 1;
          options.onRequest?.(requests, requestBody(init));
          if (requests === 1) {
            options.beforeInitial?.();
            return syntheticResponse(`${sequenceId}-initial`, calls);
          }
          return syntheticResponse(`${sequenceId}-final`, [
            messageItem(`${sequenceId}-message`, "Search complete."),
          ]);
        },
      });
      return { admitted, requests, turn };
    };
    const makeSearchCall = (
      itemId: string,
      callId: string,
      args: Record<string, unknown>,
    ): ControlObject => functionCall(itemId, callId, "search", JSON.stringify(args));

    const mainAdmission = await admit("search-main");
    const mainCall = makeSearchCall("item-search", "call-search", searchArguments);
    const searchResult = {
      status: "completed",
      operation: "search",
      offset: range.offset,
      requestedBytes: range.length,
      bytesRead: range.length,
      matches: [range.offset],
      truncated: true,
    };
    const expectedInput = [
      { role: "user", content: "search the allowed file" },
      mainCall,
      {
        type: "function_call_output",
        call_id: "call-search",
        output: JSON.stringify(searchResult),
      },
    ];
    const mainBodies: Record<string, unknown>[] = [];
    let mainRequests = 0;
    const mainTurnPromise = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(openedJournal, mainAdmission),
      selection,
      journal: openedJournal,
      maxModelRequests: 3,
      fetcher: async (_url, init) => {
        mainRequests += 1;
        const body = requestBody(init);
        mainBodies.push(body);
        const tools = body["tools"] as readonly Record<string, unknown>[];
        expect(tools.map((tool) => tool["name"])).toEqual([
          "read",
          "edit",
          "search",
          "workspace_search",
          "glob",
          "todo",
          "har",
        ]);
        expect(tools.every((tool) => tool["strict"] === true)).toBe(true);
        const input = body["input"];
        expect(Array.isArray(input)).toBe(true);
        if (!Array.isArray(input)) throw new Error("Responses request omitted its input");
        const expected = mainRequests === 1 ? expectedInput.slice(0, 1) : expectedInput;
        expect(input.map(parseResponsesToolOutput)).toEqual(expected.map(parseResponsesToolOutput));
        if (mainRequests === 1) return syntheticResponse("search-round-one", [mainCall]);
        return syntheticResponse("search-round-two", [messageItem("search-final", "Found it.")]);
      },
    });
    const mainTurn = await mainTurnPromise;
    expect(mainTurn).toMatchObject({ status: "completed", text: "Found it." });
    expect(mainTurn.toolResults).toMatchObject([
      {
        callId: "call-search",
        result: searchResult,
      },
    ]);
    expect(mainRequests).toBe(2);
    expect(mainBodies).toHaveLength(2);
    expect(approvals).toHaveLength(0);
    expect(readFileSync(file)).toEqual(originalBytes);
    expect(
      prepareFileToolBatch([
        {
          callId: "unadvertised-search",
          itemId: "item-unadvertised-search",
          name: "search",
          arguments: JSON.stringify(searchArguments),
        },
      ]),
    ).toMatchObject({ status: "invalid", reason: "unsupported-tool" });
    const mainReceipt = await openedJournal.readSubmission(mainAdmission.admission.scope);
    expect(mainReceipt?.effects.map((effect) => effect.effectId).toSorted()).toEqual(
      [
        "__sypi_file_loop_provider_round_1__",
        "call-search",
        "__sypi_file_loop_provider_round_2__",
      ].toSorted(),
    );
    expect(mainReceipt?.effects.find((effect) => effect.effectId === "call-search")).toMatchObject({
      outcome: "completed",
      recovery: "completed",
    });
    expect(
      mainReceipt?.effects.find(
        (effect) => effect.effectId === "__sypi_file_loop_provider_round_2__",
      ),
    ).toMatchObject({ outcome: "completed", recovery: "completed" });
    const searchEffect = mainReceipt?.effects.find((effect) => effect.effectId === "call-search");
    if (!searchEffect) throw new Error("completed search receipt is missing");
    const originals = createOriginalStore({
      directory: originalsDirectory,
      scope: mainAdmission.admission.scope,
      journal: openedJournal,
    });
    await expect(originals.read(searchEffect)).resolves.toMatchObject({
      operation: {
        kind: "managed-file-search",
        path: "allowed/notes.txt",
        query: "🦊",
        offset: range.offset,
        length: range.length,
        maxResults: 1,
      },
      result: searchResult,
    });

    const workspaceSearch = await runScripted("search-workspace", [
      functionCall(
        "item-workspace-search",
        "call-workspace-search",
        "workspace_search",
        JSON.stringify({
          query: "🦊",
          excludes: [],
          maxFiles: 100,
          maxBytes: 100000,
          maxResults: 10,
        }),
      ),
    ]);
    expect(workspaceSearch.turn).toMatchObject({ status: "completed" });
    expect(workspaceSearch.turn.toolResults).toMatchObject([
      {
        callId: "call-workspace-search",
        result: {
          status: "completed",
          operation: "workspace-search",
          matches: expect.arrayContaining([{ path: "allowed/notes.txt", offset: range.offset }]),
          diagnostics: expect.arrayContaining([{ path: "private.txt", reason: "denied:policy" }]),
        },
      },
    ]);

    const denied = await runScripted("search-denied", [
      makeSearchCall("item-denied-search", "call-denied-search", {
        ...searchArguments,
        path: "private.txt",
        range: { offset: 0, length: 7 },
      }),
    ]);
    expect(denied.turn).toMatchObject({ status: "completed" });
    expect(denied.turn.toolResults).toMatchObject([
      { callId: "call-denied-search", result: { status: "denied", reason: "policy" } },
    ]);
    expect(denied.requests).toBe(2);
    expect(
      (await openedJournal.readSubmission(denied.admitted.admission.scope))?.effects.map(
        (effect) => effect.effectId,
      ),
    ).not.toContain("call-denied-search");
    expect(readFileSync(privateFile, "utf8")).toBe("private sentinel\n");
    expect(readFileSync(file)).toEqual(originalBytes);

    const revokedTurn = await runScripted(
      "search-revoked",
      [makeSearchCall("item-revoked-search", "call-revoked-search", searchArguments)],
      { beforeInitial: () => revokedGrants.add("workspace-access") },
    );
    expect(revokedTurn.turn).toMatchObject({ status: "completed" });
    expect(revokedTurn.turn.toolResults).toMatchObject([
      { callId: "call-revoked-search", result: { status: "denied", reason: "revoked" } },
    ]);
    expect(
      (await openedJournal.readSubmission(revokedTurn.admitted.admission.scope))?.effects.map(
        (effect) => effect.effectId,
      ),
    ).not.toContain("call-revoked-search");
    expect(readFileSync(file)).toEqual(originalBytes);
    revokedGrants.clear();

    const validEdit = (sequenceId: string) =>
      functionCall(
        `item-edit-${sequenceId}`,
        `call-edit-${sequenceId}`,
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision: revision(originalText),
          replacement: "must-not-be-written\n",
        }),
      );
    const invalidSearches = [
      {
        label: "range",
        args: { ...searchArguments, range: { offset: 0, length: MAX_FILE_READ_BYTES + 1 } },
      },
      { label: "query", args: { ...searchArguments, query: "" } },
      { label: "limit", args: { ...searchArguments, maxResults: MAX_FILE_SEARCH_RESULTS + 1 } },
    ];
    for (const { label, args } of invalidSearches) {
      const sequenceId = `search-invalid-${label}`;
      const invalid = await runScripted(sequenceId, [
        validEdit(sequenceId),
        makeSearchCall(`item-invalid-${label}`, `call-invalid-${label}`, args),
      ]);
      expect(invalid.turn).toMatchObject({
        status: "invalid-tool-batch",
        reason: "malformed-call",
      });
      expect(invalid.requests).toBe(1);
      expect(approvals).toHaveLength(0);
      expect(readFileSync(file)).toEqual(originalBytes);
      expect(
        (await openedJournal.readSubmission(invalid.admitted.admission.scope))?.effects.map(
          (effect) => effect.effectId,
        ),
      ).toEqual(["__sypi_file_loop_provider_round_1__"]);
    }

    const beforeDuplicate = await openedJournal.lastSequence();
    rmSync(file);
    await expect(
      mainAdmission.tools.search({
        callId: "call-search",
        ...searchArguments,
      }),
    ).resolves.toEqual(searchResult);
    expect(await openedJournal.lastSequence()).toBe(beforeDuplicate);
    expect(() => readFileSync(file)).toThrow("ENOENT");
    const mismatchedSearchArguments = [
      { ...searchArguments, query: "different query" },
      {
        ...searchArguments,
        range: { offset: range.offset + 1, length: range.length - 1 },
      },
      { ...searchArguments, maxResults: 2 },
    ];
    for (const mismatchedArguments of mismatchedSearchArguments) {
      await expect(
        mainAdmission.tools.search({ callId: "call-search", ...mismatchedArguments }),
      ).rejects.toThrow("effect identity was already recorded with different content");
    }
    expect(await openedJournal.lastSequence()).toBe(beforeDuplicate);
    writeFileSync(file, originalBytes);

    const uncertainJournal: OpenJournal = {
      ...openedJournal,
      build: openedJournal.build,
      conversation: openedJournal.conversation,
      admit: (input) => openedJournal.admit(input),
      recordIntent: (scope, effectId, operation) =>
        openedJournal.recordIntent(scope, effectId, operation),
      recordResult: (scope, effectId, outcome) => {
        if (effectId === "call-search-unknown" && outcome === "completed") {
          return Promise.reject(new Error("synthetic missing search receipt"));
        }
        return openedJournal.recordResult(scope, effectId, outcome);
      },
      readSubmission: (scope) => openedJournal.readSubmission(scope),
      discoverSubmissions: async () => {
        throw new Error("unexpected journal discovery");
      },
      lastSequence: () => openedJournal.lastSequence(),
      close: () => openedJournal.close(),
    };
    const uncertainAdmission = await admitWithJournal(
      submitFrame,
      "search-unknown",
      "retain unknown search outcome",
      uncertainJournal,
      owner,
      workspace,
      originalsDirectory,
    );
    let uncertainRequests = 0;
    const uncertainTurn = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(uncertainJournal, uncertainAdmission),
      selection,
      journal: uncertainJournal,
      maxModelRequests: 3,
      fetcher: async () => {
        uncertainRequests += 1;
        return syntheticResponse("search-unknown-response", [
          makeSearchCall("item-search-unknown", "call-search-unknown", searchArguments),
        ]);
      },
    });
    expect(uncertainTurn).toMatchObject({
      status: "reconciliation-required",
      reason: "tool-outcome",
      toolResults: [
        {
          callId: "call-search-unknown",
          result: { status: "reconcile", reason: "result-unavailable" },
        },
      ],
    });
    expect(uncertainRequests).toBe(1);
    const uncertainEffect = await intentOf(
      uncertainJournal,
      uncertainAdmission.admission.scope,
      "call-search-unknown",
    );
    expect(uncertainEffect).toMatchObject({ outcome: null, recovery: "outcome-unknown" });
    await expect(
      createOriginalStore({
        directory: originalsDirectory,
        scope: uncertainAdmission.admission.scope,
        journal: uncertainJournal,
      }).read(uncertainEffect),
    ).resolves.toBeUndefined();
    const stopDuringTool = new AbortController();
    const stoppingJournal: OpenJournal = {
      ...uncertainJournal,
      recordResult: (scope, effectId, outcome) => {
        if (effectId === "call-search-stopped" && outcome === "completed") {
          stopDuringTool.abort();
          return Promise.reject(new Error("synthetic missing search receipt"));
        }
        return openedJournal.recordResult(scope, effectId, outcome);
      },
    };
    const stoppedToolAdmission = await admitWithJournal(
      submitFrame,
      "search-stopped",
      "stop while a search outcome is unknown",
      stoppingJournal,
      owner,
      workspace,
      originalsDirectory,
      "session-stopped-tool",
    );
    const stoppedTool = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(stoppingJournal, stoppedToolAdmission),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      signal: stopDuringTool.signal,
      fetcher: async () =>
        syntheticResponse("search-stopped-response", [
          makeSearchCall("item-search-stopped", "call-search-stopped", searchArguments),
        ]),
    });
    expect(stopDuringTool.signal.aborted).toBe(true);
    expect(stoppedTool).toMatchObject({
      status: "reconciliation-required",
      reason: "tool-outcome",
    });
    let afterStopRequests = 0;
    const afterStopAdmission = await admitWithJournal(
      submitFrame,
      "search-after-stopped",
      "continue after an unknown tool outcome",
      stoppingJournal,
      owner,
      workspace,
      originalsDirectory,
      "session-stopped-tool",
    );
    await expect(
      runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(stoppingJournal, afterStopAdmission),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        fetcher: async () => {
          afterStopRequests += 1;
          return syntheticResponse("search-after-stopped-response", [
            messageItem("after-stop-message", "must not be sent"),
          ]);
        },
      }),
    ).resolves.toMatchObject({
      status: "reconciliation-required",
      reason: "session-suspended",
    });
    expect(afterStopRequests).toBe(0);

    // Resuming the queue is the person's answer: the in-memory hold is lifted, so the session
    // reports its real state (the unsettled search blocks its context) instead of "cut off" again.
    resumeFileTurnSessions(stoppingJournal, afterStopAdmission.admission.scope.identity);
    const afterResumeAdmission = await admitWithJournal(
      submitFrame,
      "search-after-resume",
      "continue after the person resumed",
      stoppingJournal,
      owner,
      workspace,
      originalsDirectory,
      "session-stopped-tool",
    );
    await expect(
      runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(stoppingJournal, afterResumeAdmission),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        fetcher: async () => {
          afterStopRequests += 1;
          return syntheticResponse("search-after-resume-response", [
            messageItem("after-resume-message", "must not be sent"),
          ]);
        },
      }),
    ).resolves.toMatchObject({ status: "context-unavailable" });
    expect(afterStopRequests).toBe(0);

    const beforeUnknownDuplicate = await openedJournal.lastSequence();
    rmSync(file);
    await expect(
      uncertainAdmission.tools.search({
        callId: "call-search-unknown",
        ...searchArguments,
      }),
    ).resolves.toMatchObject({ status: "reconcile", reason: "outcome-unknown" });
    expect(await openedJournal.lastSequence()).toBe(beforeUnknownDuplicate);
    expect(() => readFileSync(file)).toThrow("ENOENT");
    expect(approvals).toHaveLength(0);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("foreground file loops queue captured profiles per session", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-loop-session-queue-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(file, "queued\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    const providerIntents: {
      readonly scope: JournalScope;
      readonly effectId: string;
      readonly operation: ControlValue;
    }[] = [];
    const observedJournal: OpenJournal = {
      ...openedJournal,
      build: openedJournal.build,
      conversation: openedJournal.conversation,
      admit: (input) => openedJournal.admit(input),
      recordIntent: (scope, effectId, operation) => {
        if (effectId.startsWith("__sypi_file_loop_provider_round_")) {
          providerIntents.push({ scope, effectId, operation });
        }
        return openedJournal.recordIntent(scope, effectId, operation);
      },
      recordResult: (scope, effectId, outcome) =>
        openedJournal.recordResult(scope, effectId, outcome),
      readSubmission: (scope) => openedJournal.readSubmission(scope),
      discoverSubmissions: async () => {
        throw new Error("unexpected journal discovery");
      },
      lastSequence: () => openedJournal.lastSequence(),
      close: () => openedJournal.close(),
    };
    journal = openedJournal;

    const profileCatalog = profiles();
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => ({ approvalId: `approval-${request.callId}` }),
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "workspace-access", directory: "allowed", operations: ["read"] }],
      },
      owner,
      profiles: profileCatalog,
      journal: observedJournal,
    });
    const submitFor = (sessionId: string, clientId: string) => {
      const submit = createClientSubmitHandler({
        runtime,
        trusted: { identity: { ...identity, sessionId }, clientId, execution },
      });
      return (sequenceId: string, text: string) =>
        submit(submitFrame(sequenceId, text, sessionId, clientId));
    };
    const admit = async (
      submit: ReturnType<typeof submitFor>,
      sequenceId: string,
      text: string,
    ) => {
      const submitted = await submit(sequenceId, text);
      expect(submissionStatus(submitted.response)).toBe("admitted");
      if (!submitted.admitted) throw new Error("client handler did not retain admission");
      return submitted.admitted;
    };

    let releaseFirst!: () => void;
    let markFirstEntered!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstEntered = new Promise<void>((resolve) => {
      markFirstEntered = resolve;
    });
    const callOrder: string[] = [];
    const startScripted = (
      label: string,
      admitted: Awaited<ReturnType<typeof admit>>,
      selection: { accountId: string; apiKey: string; model: string },
      holdFirst?: () => Promise<void>,
    ) => {
      let requests = 0;
      const fetcher: typeof fetch = async (url, init) => {
        requests++;
        callOrder.push(`${label}-${requests}`);
        expect(url).toBe("https://api.openai.com/v1/responses");
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${selection.apiKey}`);
        expect(requestBody(init)["model"]).toBe(selection.model);
        const requestId = `__sypi_file_loop_provider_round_${requests}__`;
        const intent = providerIntents.find(
          (candidate) =>
            candidate.effectId === requestId &&
            candidate.scope.submissionId === admitted.admission.scope.submissionId,
        );
        expect(intent?.scope).toEqual(admitted.admission.scope);
        expect(intent?.operation).toMatchObject({
          kind: "responses-file-turn",
          phase: "loop-round",
          accountId: selection.accountId,
          model: selection.model,
        });
        if (requests === 1) {
          if (holdFirst) await holdFirst();
          return syntheticResponse(`${label}-read`, [
            functionCall(
              `item-${label}-read`,
              `call-${label}-read`,
              "read",
              '{"path":"allowed/notes.txt"}',
            ),
          ]);
        }
        if (requests === 2) {
          return syntheticResponse(`${label}-final`, [
            messageItem(`message-${label}-final`, `${label} complete`),
          ]);
        }
        throw new Error(`${label} sent an unexpected third request`);
      };
      return {
        fetcher,
        requests: () => requests,
      };
    };

    const sameSession = submitFor("session-queue", "client-first");
    const firstAdmission = await admit(sameSession, "queue-first", "first queued turn");
    const secondAdmission = await admit(
      submitFor("session-queue", "client-second"),
      "queue-second",
      "second queued turn",
    );
    expect(secondAdmission.admission.profile.profile.sections.appearance.values["theme"]).toBe(
      "day",
    );
    const firstSelection = {
      accountId: "account-first",
      apiKey: "key-first",
      model: "model-first",
    };
    const secondSelection = {
      accountId: firstSelection.accountId,
      apiKey: "key-second",
      model: "model-second",
    };
    const firstScript = startScripted("first", firstAdmission, firstSelection, async () => {
      markFirstEntered();
      await firstGate;
    });
    const secondScript = startScripted("second", secondAdmission, { ...secondSelection });
    const firstPromise = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, firstAdmission),
      selection: firstSelection,
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher: firstScript.fetcher,
    });
    await firstEntered;

    const secondLoopInput = {
      admitted: await startAdmitted(observedJournal, secondAdmission),
      selection: secondSelection,
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher: secondScript.fetcher,
    };
    const secondPromise = runAdmittedResponsesFileLoop(secondLoopInput);
    expect(runAdmittedResponsesFileLoop({ ...secondLoopInput })).toBe(secondPromise);
    secondSelection.accountId = "account-changed";
    secondSelection.apiKey = "key-changed";
    secondSelection.model = "model-changed";
    secondLoopInput.maxModelRequests = 1;

    profileCatalog.openDraft("client-second", "profile-a");
    profileCatalog.updateDraft("client-second", "profile-a", {
      appearance: { local: { theme: "night" } },
    });
    expect(profileCatalog.saveDraft("client-second", "profile-a").status).toBe("saved");
    expect(
      profileCatalog.resolve("client-second", "profile-a").sections.appearance.values["theme"],
    ).toBe("night");
    expect(secondAdmission.admission.profile.profile.sections.appearance.values["theme"]).toBe(
      "day",
    );

    const independentAdmission = await admit(
      submitFor("session-independent", "client-independent"),
      "queue-independent",
      "independent session turn",
    );
    const independentSelection = {
      accountId: "account-independent",
      apiKey: "key-independent",
      model: "model-independent",
    };
    const independentScript = startScripted(
      "independent",
      independentAdmission,
      independentSelection,
    );
    const independentResult = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, independentAdmission),
      selection: independentSelection,
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher: independentScript.fetcher,
    });
    expect(independentResult).toMatchObject({ status: "completed", text: "independent complete" });
    expect(independentScript.requests()).toBe(2);
    expect(secondScript.requests()).toBe(0);

    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    expect(firstResult).toMatchObject({ status: "completed", text: "first complete" });
    expect(secondResult).toMatchObject({ status: "completed", text: "second complete" });
    expect(firstResult.toolResults).toMatchObject([
      { callId: "call-first-read", result: { status: "completed", text: "queued\n" } },
    ]);
    expect(secondResult.toolResults).toMatchObject([
      { callId: "call-second-read", result: { status: "completed", text: "queued\n" } },
    ]);
    expect(callOrder).toEqual([
      "first-1",
      "independent-1",
      "independent-2",
      "first-2",
      "second-1",
      "second-2",
    ]);
    expect(secondScript.requests()).toBe(2);
    for (const [admitted, callId] of [
      [firstAdmission, "call-first-read"],
      [secondAdmission, "call-second-read"],
      [independentAdmission, "call-independent-read"],
    ] as const) {
      const receipt = await observedJournal.readSubmission(admitted.admission.scope);
      expect(receipt?.scope).toEqual(admitted.admission.scope);
      expect(receipt?.effects.map((effect) => effect.effectId)).toContain(callId);
      expect(receipt?.effects.map((effect) => effect.effectId)).toContain(
        "__sypi_file_loop_provider_round_2__",
      );
    }

    const crossBindingResults: { status: string; fetches: number }[] = [];
    for (const stoppedText of ["received before Stop", "", "received with native call"] as const) {
      const hasNativeCall = stoppedText === "received with native call";
      const stoppedSession = `session-stopped-${stoppedText.length}`;
      const stoppedAdmission = await admit(
        submitFor(stoppedSession, "client-stopped"),
        `stopped-${stoppedText.length}`,
        "start a stoppable reply",
      );
      const controller = new AbortController();
      const selection = {
        accountId: "account-stopped",
        apiKey: "key-stopped",
        model: "model-stopped",
      };
      let stoppedFetches = 0;
      const stoppedInput = {
        admitted: await startAdmitted(observedJournal, stoppedAdmission),
        selection,
        journal: observedJournal,
        maxModelRequests: 3,
        signal: controller.signal,
        fetcher: (async () => {
          stoppedFetches++;
          controller.abort();
          return syntheticResponse("known-stopped", [
            messageItem("stopped-message", stoppedText),
            ...(hasNativeCall
              ? [
                  functionCall(
                    "pending-native",
                    "pending-read",
                    "read",
                    '{"path":"allowed/notes.txt"}',
                  ),
                ]
              : []),
          ]);
        }) as typeof fetch,
      };
      const stoppedPromise = runAdmittedResponsesFileLoop(stoppedInput);
      const stoppedResult = await stoppedPromise;
      expect(stoppedResult).toMatchObject({ status: "stopped" });
      expect(
        (await observedJournal.readSubmission(stoppedAdmission.admission.scope))?.effects,
      ).toMatchObject([{ outcome: "completed" }]);
      expect(runAdmittedResponsesFileLoop(stoppedInput)).toBe(stoppedPromise);
      const nextAdmission = await admit(
        submitFor(stoppedSession, "client-stopped"),
        `after-stopped-${stoppedText.length}`,
        "continue from the received reply",
      );
      let nextFetches = 0;
      const nextResult = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(observedJournal, nextAdmission),
        selection,
        journal: observedJournal,
        maxModelRequests: 3,
        fetcher: async (_url, init) => {
          nextFetches++;
          expect(requestBody(init)["input"]).toEqual([
            { role: "user", content: "start a stoppable reply" },
            ...(stoppedText.length > 0 ? [{ role: "assistant", content: stoppedText }] : []),
            { role: "user", content: "continue from the received reply" },
          ]);
          return syntheticResponse("continued", [
            messageItem("continued-message", "continued safely"),
          ]);
        },
      });
      expect(nextResult).toMatchObject({ status: "completed", text: "continued safely" });
      expect(nextFetches).toBe(1);
      expect(stoppedFetches).toBe(1);
      const otherOwner = await admit(
        submitFor(stoppedSession, "client-other-owner"),
        "stopped-other-binding",
        "do not reinterpret the stopped projection",
      );
      let otherFetches = 0;
      const otherResult = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(observedJournal, otherOwner),
        selection: { ...selection, accountId: "other-account" },
        journal: observedJournal,
        maxModelRequests: 3,
        fetcher: async () => {
          otherFetches++;
          return syntheticResponse("wrong-owner", [messageItem("wrong-owner", "wrong")]);
        },
      });
      crossBindingResults.push({ status: otherResult.status, fetches: otherFetches });
    }
    // Empty stopped text retains nothing bound to the first account, so only retained text refuses.
    expect(crossBindingResults).toEqual([
      { status: "context-unavailable", fetches: 0 },
      { status: "completed", fetches: 1 },
      { status: "context-unavailable", fetches: 0 },
    ]);

    const unknownAdmission = await admit(
      submitFor("session-unknown", "client-unknown"),
      "queue-unknown",
      "unknown provider outcome",
    );
    let unknownFetches = 0;
    const unknownResult = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, unknownAdmission),
      selection: { accountId: "account-unknown", apiKey: "key-unknown", model: "model-unknown" },
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher: async () => {
        unknownFetches++;
        throw new Error("synthetic provider outcome is unknown");
      },
    });
    expect(unknownResult).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    const suppressedAdmission = await admit(
      submitFor("session-unknown", "client-unknown"),
      "queue-suppressed",
      "a request that never produced a reply does not block the next message",
    );
    let suppressedFetches = 0;
    const suppressed = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, suppressedAdmission),
      selection: { accountId: "account-suppressed", apiKey: "key-suppressed", model: "model" },
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher: async () => {
        suppressedFetches++;
        return syntheticResponse("next-message", [messageItem("next-message", "carried on")]);
      },
    });
    // A model request has no workspace effect, so its unknown outcome closed the submission.
    expect(unknownResult).toMatchObject({ closed: true });
    expect(suppressed).toMatchObject({ status: "completed", text: "carried on" });
    expect(unknownFetches).toBe(1);
    expect(suppressedFetches).toBe(1);

    const controlAdmission = await admit(
      submitFor("session-after-unknown", "client-after-unknown"),
      "queue-after-unknown",
      "independent control after unknown",
    );
    const controlSelection = {
      accountId: "account-control",
      apiKey: "key-control",
      model: "model-control",
    };
    const controlScript = startScripted("control", controlAdmission, controlSelection);
    const controlResult = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(observedJournal, controlAdmission),
      selection: controlSelection,
      journal: observedJournal,
      maxModelRequests: 3,
      fetcher: controlScript.fetcher,
    });
    expect(controlResult).toMatchObject({ status: "completed", text: "control complete" });
    expect(controlScript.requests()).toBe(2);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

async function admitWithJournal(
  frame: (sequenceId: string, text: string, sessionId: string) => Uint8Array,
  sequenceId: string,
  text: string,
  journal: Journal,
  owner: ManagedFileOwnerPort,
  workspaceRoot: string,
  originalsDirectory?: string,
  sessionId = identity.sessionId,
) {
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot,
    policy: {
      grants: [{ id: "workspace-access", directory: "allowed", operations: ["read", "edit"] }],
    },
    owner,
    profiles: profiles(),
    journal,
    ...(originalsDirectory === undefined ? {} : { originalsDirectory }),
  });
  const response = await createClientSubmitHandler({
    runtime,
    trusted: { identity: { ...identity, sessionId }, clientId: "client-1", execution },
  })(frame(sequenceId, text, sessionId));
  if (!response.admitted) throw new Error("client handler did not retain uncertain admission");
  return response.admitted;
}

it("xAI Responses file work preserves admitted authority and native call pairing", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-xai-file-turn-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "before\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const approvals: ManagedFileApprovalRequest[] = [];
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
      },
      owner: {
        requestEdit: async (request) => {
          approvals.push(request);
          return { approvalId: `approval-${request.callId}` };
        },
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-xai", execution },
    });
    const admittedResult = await submit(submitFrame("xai-file-turn", "read then attempt edit"));
    if (!admittedResult.admitted) throw new Error("xAI file turn was not admitted");
    const admitted = admittedResult.admitted;
    const selection = {
      service: "xai" as const,
      accountId: "xai-file-account",
      apiKey: "xai-file-key",
      model: "xai-file-model",
    };
    const expectedRevision = revision("before\n");
    const firstOutput: ControlObject[] = [
      {
        id: "xai-reasoning-1",
        type: "reasoning",
        encrypted_content: "opaque-reasoning-one",
        provider_extension: { nested: ["preserve", 27] },
      },
      functionCall("xai-read-item", "xai-read-call", "read", '{"path":"allowed/notes.txt"}'),
      functionCall(
        "xai-edit-item",
        "xai-edit-call",
        "edit",
        JSON.stringify({
          path: "allowed/notes.txt",
          expectedRevision,
          replacement: "must not be written\n",
        }),
      ),
    ];
    const finalOutput = [messageItem("xai-final-message", "Read completed; edit was denied.")];
    const requests: {
      readonly url: string;
      readonly headers: Headers;
      readonly init: RequestInit | undefined;
      readonly body: Record<string, unknown>;
    }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const rawUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      requests.push({
        url: rawUrl,
        headers: new Headers(init?.headers),
        init,
        body: requestBody(init),
      });
      return requests.length === 1
        ? syntheticResponse("xai-file-response-1", firstOutput)
        : syntheticResponse("xai-file-response-2", finalOutput);
    };

    const turn = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    expect(turn).toMatchObject({ status: "completed", text: "Read completed; edit was denied." });
    expect(turn.responses[0]?.provider).toBe("xai-responses");
    expect(turn.toolResults).toMatchObject([
      {
        callId: "xai-read-call",
        result: { status: "completed", operation: "read", text: "before\n" },
      },
      { callId: "xai-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.x.ai/v1/responses",
      "https://api.x.ai/v1/responses",
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer xai-file-key",
      "Bearer xai-file-key",
    ]);
    expect(requests.every(({ init }) => init?.redirect === "manual")).toBe(true);
    expect(requests.every(({ body }) => body["store"] === false)).toBe(true);
    expect(requests.map(({ body }) => body["include"])).toEqual([
      ["reasoning.encrypted_content"],
      ["reasoning.encrypted_content"],
    ]);
    const firstTools = requests[0]?.body["tools"];
    expect(Array.isArray(firstTools)).toBe(true);
    if (!Array.isArray(firstTools)) throw new Error("xAI file tools were not sent");
    expect(firstTools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "function", name: "read" }),
        expect.objectContaining({ type: "function", name: "edit" }),
      ]),
    );
    expect(firstTools.length).toBeGreaterThanOrEqual(2);
    expect(firstTools.every((tool) => isControlObject(tool) && tool["type"] === "function")).toBe(
      true,
    );
    expect(
      firstTools.every((tool) => isControlObject(tool) && !Object.hasOwn(tool, "strict")),
    ).toBe(true);
    const secondInput = requests[1]?.body["input"];
    if (!Array.isArray(secondInput)) throw new Error("xAI continuation omitted its input");
    const readResult = {
      status: "completed",
      operation: "read",
      text: "before\n",
      revision: expectedRevision,
    };
    const expectedSecondInput: ControlValue[] = [
      { role: "user", content: "read then attempt edit" },
      ...firstOutput,
      { type: "function_call_output", call_id: "xai-read-call", output: readResult },
      {
        type: "function_call_output",
        call_id: "xai-edit-call",
        output: { status: "denied", reason: "policy" },
      },
    ];
    expect(secondInput.map(parseResponsesToolOutput)).toEqual(expectedSecondInput);
    const requestCut = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_file_loop_provider_round_2__",
    );
    expect(requestCut?.providerId).toBe("xai-responses");
    expect(requestCut?.accountBindingId).toBe(selection.accountId);
    const foreignProviderSubmission = await submit(
      submitFrame("xai-foreign-provider", "Do not project foreign reasoning."),
    );
    if (!foreignProviderSubmission.admitted) {
      throw new Error("foreign-provider control was not admitted");
    }
    const foreignProviderTurn = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journal, foreignProviderSubmission.admitted),
      selection: {
        accountId: "openai-file-account",
        apiKey: "openai-file-key",
        model: "openai-file-model",
      },
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignProviderTurn).toMatchObject({ status: "context-unavailable" });

    const foreignAccountSubmission = await submit(
      submitFrame("xai-foreign-account", "Do not project another account's reasoning."),
    );
    if (!foreignAccountSubmission.admitted) {
      throw new Error("foreign-account control was not admitted");
    }
    const foreignAccountTurn = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journal, foreignAccountSubmission.admitted),
      selection: { ...selection, accountId: "xai-other-account", apiKey: "xai-other-key" },
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignAccountTurn).toMatchObject({ status: "context-unavailable" });
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe("before\n");
    expect(approvals).toHaveLength(0);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("Meta Responses replays encrypted tool history without widening file authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-meta-file-turn-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "before\n");
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const approvals: ManagedFileApprovalRequest[] = [];
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
      },
      owner: {
        requestEdit: async (request) => {
          approvals.push(request);
          return { approvalId: `approval-${request.callId}` };
        },
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-meta", execution },
    });
    const accepted = await submit(submitFrame("meta-file-turn", "read and attempt an edit"));
    if (!accepted.admitted) throw new Error("Meta file turn was not admitted");
    const admitted = accepted.admitted;
    const metaOptions = {
      reasoning: { effort: "high" as const },
      maxOutputTokens: 1024,
      promptCacheRetention: "in_memory" as const,
    };
    const selection = {
      service: "meta" as const,
      accountId: "meta-file-account",
      apiKey: "synthetic-meta-file-key",
      model: "meta-file-model",
      metaOptions,
    };
    const expectedRevision = revision("before\n");
    const reasoning = {
      id: "rs-meta-file-1",
      type: "reasoning",
      summary: [],
      encrypted_content: "opaque-meta-file-ciphertext",
      provider_extension: { kept: ["as-is", 3] },
    };
    const commentary = {
      ...messageItem("meta-commentary-1", "I will check the file first."),
      phase: "commentary",
    };
    const readCall = functionCall(
      "meta-read-item",
      "meta-read-call",
      "read",
      '{"path":"allowed/notes.txt"}',
    );
    const editCall = functionCall(
      "meta-edit-item",
      "meta-edit-call",
      "edit",
      JSON.stringify({
        path: "allowed/notes.txt",
        expectedRevision,
        replacement: "must remain unchanged\n",
      }),
    );
    const firstOutput = [reasoning, commentary, readCall, editCall];
    const requests: {
      readonly url: string;
      readonly headers: Headers;
      readonly init: RequestInit | undefined;
      readonly body: Record<string, unknown>;
    }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const rawUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      requests.push({
        url: rawUrl,
        headers: new Headers(init?.headers),
        init,
        body: requestBody(init),
      });
      return requests.length === 1
        ? syntheticResponse("meta-file-response-1", firstOutput)
        : syntheticResponse("meta-file-response-2", [
            messageItem("meta-final-message", "Read completed; the edit was denied."),
          ]);
    };

    const turnPromise = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    Reflect.set(metaOptions.reasoning, "effort", "xhigh");
    const turn = await turnPromise;

    expect(turn).toMatchObject({
      status: "completed",
      text: "Read completed; the edit was denied.",
      toolResults: [
        {
          callId: "meta-read-call",
          result: { status: "completed", operation: "read", text: "before\n" },
        },
        { callId: "meta-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(turn.responses[0]?.provider).toBe("meta-responses");
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.meta.ai/v1/responses",
      "https://api.meta.ai/v1/responses",
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer synthetic-meta-file-key",
      "Bearer synthetic-meta-file-key",
    ]);
    expect(requests).toHaveLength(2);
    expect(requests.every(({ init }) => init?.redirect === "manual")).toBe(true);
    expect(requests.map(({ body }) => [body["store"], body["include"], body["reasoning"]])).toEqual(
      [
        [false, ["reasoning.encrypted_content"], { effort: "high" }],
        [false, ["reasoning.encrypted_content"], { effort: "high" }],
      ],
    );
    const secondInput = requests[1]?.body["input"];
    if (!Array.isArray(secondInput)) throw new Error("Meta continuation omitted its input");
    expect(secondInput.map(parseResponsesToolOutput)).toEqual([
      { role: "user", content: "read and attempt an edit" },
      ...firstOutput,
      {
        type: "function_call_output",
        call_id: "meta-read-call",
        output: {
          status: "completed",
          operation: "read",
          text: "before\n",
          revision: expectedRevision,
        },
      },
      {
        type: "function_call_output",
        call_id: "meta-edit-call",
        output: { status: "denied", reason: "policy" },
      },
    ]);
    expect(requests[1]?.body["max_output_tokens"]).toBe(1024);
    expect(requests[1]?.body["prompt_cache_retention"]).toBe("in_memory");
    expect(readFileSync(file, "utf8")).toBe("before\n");
    expect(approvals).toHaveLength(0);
    expect(requests).toHaveLength(2);

    const malformed = await submit(submitFrame("meta-malformed-history", "reject malformed data"));
    if (!malformed.admitted) throw new Error("malformed-history control was not admitted");
    const beforeMalformed = requests.length;
    const refused = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journal, malformed.admitted),
      selection: {
        ...selection,
        metaOptions: {
          reasoning: { effort: "high" },
          maxOutputTokens: 1024,
          promptCacheRetention: "in_memory",
        },
      },
      journal,
      maxModelRequests: 1,
      fetcher: async (url, init) => {
        const rawUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
        requests.push({
          url: rawUrl,
          headers: new Headers(init?.headers),
          init,
          body: requestBody(init),
        });
        return syntheticResponse("meta-malformed-response", [
          { id: "rs-missing-ciphertext", type: "reasoning", summary: [] },
          functionCall(
            "meta-malformed-read",
            "meta-malformed-call",
            "read",
            '{"path":"allowed/notes.txt"}',
          ),
        ]);
      },
    });
    expect(refused).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    expect(requests).toHaveLength(beforeMalformed + 1);
    expect(refused.toolResults).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("before\n");
    expect(approvals).toHaveLength(0);

    const duplicateSubmit = createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { ...identity, sessionId: "session-meta-duplicate-ids" },
        clientId: "client-meta-duplicate-ids",
        execution,
      },
    });
    const duplicateAdmission = await duplicateSubmit(
      submitFrame(
        "meta-duplicate-item-ids",
        "do not run duplicate-item calls",
        "session-meta-duplicate-ids",
        "client-meta-duplicate-ids",
      ),
    );
    if (!duplicateAdmission.admitted) {
      throw new Error("duplicate-item control was not admitted");
    }
    const beforeDuplicate = requests.length;
    const duplicateCalls = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(journal, duplicateAdmission.admitted),
      selection: {
        ...selection,
        metaOptions: {
          reasoning: { effort: "high" },
          maxOutputTokens: 1024,
          promptCacheRetention: "in_memory",
        },
      },
      journal,
      maxModelRequests: 1,
      fetcher: async (url, init) => {
        const rawUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
        requests.push({
          url: rawUrl,
          headers: new Headers(init?.headers),
          init,
          body: requestBody(init),
        });
        return syntheticResponse("meta-duplicate-item-response", [
          functionCall(
            "meta-duplicate-item-id",
            "meta-duplicate-read-call",
            "read",
            '{"path":"allowed/notes.txt"}',
          ),
          functionCall(
            "meta-duplicate-item-id",
            "meta-duplicate-edit-call",
            "edit",
            JSON.stringify({
              path: "allowed/notes.txt",
              expectedRevision,
              replacement: "must remain unchanged\n",
            }),
          ),
        ]);
      },
    });
    expect(duplicateCalls).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      toolResults: [],
    });
    expect(requests).toHaveLength(beforeDuplicate + 1);
    expect(readFileSync(file, "utf8")).toBe("before\n");
    expect(approvals).toHaveLength(0);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("stopping the Responses tool phase keeps paired history for the next message", async () => {
  // The run stops between two reads, so they must run one after the other.
  setParallelReads(false);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-responses-tool-stop-"));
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
    let approvalsRequested = 0;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => {
        approvalsRequested += 1;
        enterApproval();
        return approvalDecision;
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const admit = (sessionId: string, sequenceId: string, text: string) =>
      admitWithJournal(
        submitFrame,
        sequenceId,
        text,
        stoppingJournal,
        owner,
        workspace,
        undefined,
        sessionId,
      );
    const selection = { accountId: "account-tool-stop", apiKey: "key-tool-stop", model: "model" };
    const readCall = (id: string) =>
      functionCall(`item-${id}`, id, "read", '{"path":"allowed/notes.txt"}');
    const editCall = functionCall(
      "item-edit",
      "call-edit",
      "edit",
      JSON.stringify({
        path: "allowed/notes.txt",
        expectedRevision: revision("before\n"),
        replacement: "after\n",
      }),
    );
    const continueSession = async (sessionId: string, sequenceId: string) => {
      let nextInput: unknown;
      const next = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(
          stoppingJournal,
          await admit(sessionId, sequenceId, "keep going"),
        ),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        fetcher: async (_url, init) => {
          nextInput = requestBody(init)["input"];
          return syntheticResponse(`${sequenceId}-reply`, [messageItem("reply", "continued")]);
        },
      });
      expect(next).toMatchObject({ status: "completed", text: "continued" });
      return nextInput as ControlObject[];
    };
    const approvalAdmission = await admit("session-approval-stop", "approval-stop", "edit it");
    const approvalRun = runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(stoppingJournal, approvalAdmission),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      signal: approvalStop.signal,
      fetcher: async () =>
        syntheticResponse("approval-stop-response", [editCall, readCall("call-after-edit")]),
    });
    await approvalEntered;
    approvalStop.abort();
    decideApproval(undefined);
    const approvalStopped = await approvalRun;
    expect(approvalStopped).toMatchObject({
      status: "stopped",
      toolResults: [
        { callId: "call-edit", result: { status: "denied", reason: "stopped" } },
        { callId: "call-after-edit", result: { status: "denied", reason: "stopped" } },
      ],
    });
    expect(approvalsRequested).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("before\n");
    expect(
      (await openedJournal.readSubmission(approvalAdmission.admission.scope))?.effects.map(
        (effect) => [effect.effectId, effect.outcome],
      ),
    ).toContainEqual(["call-edit", "cancelled"]);
    expect(
      callsAndOutputs(await continueSession("session-approval-stop", "approval-next")),
    ).toEqual([
      ["function_call", "call-edit"],
      ["function_call", "call-after-edit"],
      ["function_call_output", "call-edit"],
      ["function_call_output", "call-after-edit"],
    ]);
    expect(approvalsRequested).toBe(1);

    // (b) Stop between calls: the finished read stays real, the calls that never ran are refused.
    const betweenAdmission = await admit("session-between-stop", "between-stop", "read twice");
    const betweenStopped = await runAdmittedResponsesFileLoop({
      admitted: await startAdmitted(stoppingJournal, betweenAdmission),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      signal: stopAfterRead.signal,
      fetcher: async () =>
        syntheticResponse("between-stop-response", [
          readCall("call-read-1"),
          readCall("call-read-2"),
          readCall("call-read-3"),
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
    const betweenInput = await continueSession("session-between-stop", "between-next");
    expect(callsAndOutputs(betweenInput)).toEqual([
      ["function_call", "call-read-1"],
      ["function_call", "call-read-2"],
      ["function_call", "call-read-3"],
      ["function_call_output", "call-read-1"],
      ["function_call_output", "call-read-2"],
      ["function_call_output", "call-read-3"],
    ]);
    expect(
      parseResponsesToolOutput(
        betweenInput.find(
          (item) => item["type"] === "function_call_output" && item["call_id"] === "call-read-1",
        ) as ControlObject,
      ),
    ).toMatchObject({ output: { status: "completed", text: "before\n" } });
    expect(
      parseResponsesToolOutput(
        betweenInput.find(
          (item) => item["type"] === "function_call_output" && item["call_id"] === "call-read-3",
        ) as ControlObject,
      ),
    ).toMatchObject({ output: { status: "denied", reason: "stopped" } });
  } finally {
    setParallelReads(true);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

const callsAndOutputs = (input: ControlObject[]) =>
  input
    .filter((item) => item["type"] === "function_call" || item["type"] === "function_call_output")
    .map((item) => [item["type"], item["call_id"]]);

// (a) Stop while a call waits for approval: the cancelled call and the untouched siblings pair.
const approvalStop = new AbortController();
