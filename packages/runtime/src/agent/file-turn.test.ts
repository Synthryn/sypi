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
import type { ManagedFileApprovalRequest, ManagedFileOwnerPort } from "../tools/managed-files.ts";
import { MAX_FILE_READ_BYTES } from "../tools/file-read.ts";
import { createClientSubmitHandler } from "../sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { openJournal, type Journal, type JournalScope } from "../storage/journal.ts";
import { runAdmittedResponsesFileTurn } from "./file-turn.ts";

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

function submitFrame(sequenceId: string, text: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    execution: { ...execution },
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
        item_id: item["id"] as string,
        arguments: item["arguments"] as string,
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
  const temporary = mkdtempSync(join(tmpdir(), "sypi-admitted-responses-turn-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  let journal: Journal | undefined;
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
    const admit = async (sequenceId: string, text: string) => {
      const result = await submit(submitFrame(sequenceId, text));
      expect(submissionStatus(result.response)).toBe("admitted");
      if (!result.admitted) throw new Error("client handler did not retain admission");
      return result.admitted;
    };

    const admitted = await admit("submission-main", "do safe file work");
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
      expect(body["input"]).toEqual(initialRequest ? initialInput : continuationInput);
      const tools = body["tools"] as readonly Record<string, unknown>[];
      expect(tools.map((tool) => tool["name"])).toEqual(["read", "edit"]);
      expect(tools.every((tool) => tool["strict"] === true)).toBe(true);
      return syntheticResponse(
        initialRequest ? "response-first-1" : "response-second-1",
        initialRequest ? initialOutput : finalOutput,
      );
    };

    const turnPromise = runAdmittedResponsesFileTurn({
      admitted,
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
      admitted: duplicateSubmission.admitted,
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
      admitted: deniedAdmission,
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
      const invalidAdmission = await admit(sequenceId, "reject the invalid batch before effects");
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
        admitted: invalidAdmission,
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
      admitted: moreAdmission,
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
    );
    let unknownFetches = 0;
    const unknownFetcher: typeof fetch = async () => {
      unknownFetches++;
      throw new Error("synthetic connection lost after send");
    };
    const unknownPromise = runAdmittedResponsesFileTurn({
      admitted: unknownAdmission,
      selection: providerSelection,
      journal,
      fetcher: unknownFetcher,
    });
    await expect(unknownPromise).resolves.toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    const repeatedUnknown = runAdmittedResponsesFileTurn({
      admitted: unknownAdmission,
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
    const uncertainJournal: Journal = {
      build: journal.build,
      admit: (input) => journal?.admit(input) as ReturnType<Journal["admit"]>,
      recordIntent: (scope, effectId, operation) =>
        journal?.recordIntent(scope, effectId, operation) as ReturnType<Journal["recordIntent"]>,
      recordResult: (scope, effectId, outcome) => {
        if (effectId === "call-uncertain-edit" && outcome === "completed") {
          throw new Error("synthetic lost result receipt");
        }
        return journal?.recordResult(scope, effectId, outcome) as ReturnType<
          Journal["recordResult"]
        >;
      },
      readSubmission: (scope) =>
        journal?.readSubmission(scope) as ReturnType<Journal["readSubmission"]>,
      lastSequence: () => journal?.lastSequence() as ReturnType<Journal["lastSequence"]>,
      close: () => journal?.close() as ReturnType<Journal["close"]>,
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
      admitted: uncertainAdmission,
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
      admitted: uncertainAdmission,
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

async function admitWithJournal(
  frame: (sequenceId: string, text: string) => Uint8Array,
  sequenceId: string,
  text: string,
  journal: Journal,
  owner: ManagedFileOwnerPort,
  workspaceRoot: string,
) {
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot,
    policy: {
      grants: [{ id: "workspace-access", directory: "allowed", operations: ["read", "edit"] }],
    },
    owner,
    profiles: profiles(),
    journal,
  });
  const response = await createClientSubmitHandler({
    runtime,
    trusted: { identity, clientId: "client-1", execution },
  })(frame(sequenceId, text));
  if (!response.admitted) throw new Error("client handler did not retain uncertain admission");
  return response.admitted;
}
