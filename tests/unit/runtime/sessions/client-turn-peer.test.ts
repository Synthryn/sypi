import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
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
import { openJournal, type Journal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
  type ClientTurnProgress,
} from "../../../../packages/runtime/src/sessions/client-turn-peer.ts";

const identity: EventHistoryIdentity = {
  runtimeId: "runtime-1",
  historyId: "history-1",
  sessionId: "session-1",
};
const viewExecution = {
  profileId: "profile-a",
  runId: "view-run",
  generation: "view-generation",
  configRevision: "view-revision",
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

function frame(
  rpcId: string,
  sequenceId: string,
  selectedIdentity: EventHistoryIdentity,
): Uint8Array {
  return encodeRpcRequest("client.session.submit", rpcId, {
    sequenceId,
    payload: { text: "Show the selected live response." },
    selectionRevision: issueClientSelectionToken({
      identity: selectedIdentity,
      clientId: "client-a",
      execution: viewExecution,
    }),
  });
}

function sse(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
}

interface GatedResponse {
  readonly response: Response;
  readonly released: boolean;
  release(): void;
}

function gatedResponse(first: string, rest: string | readonly string[]): GatedResponse {
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let released = false;
  let cancelled = false;
  let finished = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(first));
    },
    async pull(controller) {
      if (finished) return;
      await gate;
      if (cancelled || finished) return;
      finished = true;
      for (const chunk of typeof rest === "string" ? [rest] : rest) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
    cancel() {
      cancelled = true;
      releaseGate();
    },
  });
  return {
    response: new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    get released() {
      return released;
    },
    release() {
      released = true;
      releaseGate();
    },
  };
}

function generateContentEvent(parts: readonly Record<string, unknown>[], finish = false): string {
  return `data: ${JSON.stringify({
    candidates: [
      {
        index: 0,
        content: { role: "model", parts },
        ...(finish ? { finishReason: "STOP" } : {}),
      },
    ],
  })}\n\n`;
}

function fragmentedResponse(data: string): Response {
  const bytes = new TextEncoder().encode(data);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 7) {
        controller.enqueue(bytes.slice(offset, offset + 7));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function stringFragments(data: string): readonly string[] {
  const fragments: string[] = [];
  for (let offset = 0; offset < data.length; offset += 7) {
    fragments.push(data.slice(offset, offset + 7));
  }
  return fragments;
}

function responseFrames(text: string): { readonly first: string; readonly rest: string } {
  const id = "response-1";
  const itemId = "message-1";
  const item = {
    id: itemId,
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
  return {
    first:
      sse("response.output_item.added", {
        type: "response.output_item.added",
        response_id: id,
        output_index: 0,
        item: { id: itemId, type: "message", role: "assistant", content: [] },
      }) +
      sse("response.output_text.delta", {
        type: "response.output_text.delta",
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: itemId,
        delta: text,
      }),
    rest:
      sse("response.output_text.done", {
        type: "response.output_text.done",
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: itemId,
        text,
      }) +
      sse("response.output_item.done", {
        type: "response.output_item.done",
        response_id: id,
        output_index: 0,
        item,
      }) +
      sse("response.completed", {
        type: "response.completed",
        response: { id, status: "completed", output: [item] },
      }),
  };
}

function messagesFrames(
  firstText: string,
  finalText: string,
): { readonly first: string; readonly rest: string } {
  return {
    first:
      sse("message_start", {
        type: "message_start",
        message: {
          id: "message-1",
          type: "message",
          role: "assistant",
          model: "synthetic-model",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      }) +
      sse("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      }) +
      (firstText.length === 0
        ? ""
        : sse("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: firstText },
          })),
    rest:
      (finalText === firstText
        ? ""
        : sse("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: finalText.slice(firstText.length) },
          })) +
      sse("content_block_stop", { type: "content_block_stop", index: 0 }) +
      sse("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      }) +
      sse("message_stop", { type: "message_stop" }),
  };
}

function beforeDeadline<T>(promise: Promise<T>, timeoutMessage: () => string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutMessage())), 4_000);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

it("client turn progress precedes completion without leaking credentials", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-client-turn-peer-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  mkdirSync(allowed, { recursive: true });
  writeFileSync(file, "before\n");
  let journal: Journal | undefined;
  const gates: GatedResponse[] = [];
  const peers: Array<ReturnType<typeof createRuntimeClientPeer>> = [];
  const approvals: ManagedFileApprovalRequest[] = [];
  try {
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        return { approvalId: `approved-${request.callId}` };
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
    const executions = new Map<string, unknown>();
    const promotions = new Map<string, Promise<void>>();
    const submitFor = (trustedIdentity: EventHistoryIdentity) => {
      const baseSubmit = createClientSubmitHandler({
        runtime,
        trusted: { identity: trustedIdentity, clientId: "client-a", execution: viewExecution },
      });
      return async (request: Uint8Array) => {
        const result = await baseSubmit(request);
        if (result.admitted) {
          executions.set(result.admitted.admission.scope.submissionId, result.admitted.execution);
          const key = JSON.stringify(result.admitted.admission.scope);
          let promotion = promotions.get(key);
          if (!promotion) {
            const scope = result.admitted.admission.scope;
            promotion = (async () => {
              const receipt = await openedJournal.readQueue(scope);
              if (receipt?.state === "queued")
                await openedJournal.transitionQueue({
                  scope,
                  expectedVersion: receipt.version,
                  state: "running",
                });
            })();
            promotions.set(key, promotion);
          }
          await promotion;
        }
        return result;
      };
    };

    const runScenario = async (input: {
      readonly provider: "responses" | "messages" | "generate-content";
      readonly sequenceId: string;
      readonly sessionId?: string;
      readonly apiKey: string;
      readonly first: string;
      readonly rest: string | readonly string[];
      readonly additionalResponses?: readonly Response[];
      readonly duplicate?: boolean;
      readonly expectedFirstProgress: string;
      readonly expectedStatus: ClientTurnDisplayResult["status"];
      readonly expectedFinalText?: string;
      readonly fragmentedCredential?: string;
      readonly maxModelRequests?: number;
      readonly maxOutputTokens?: number;
      readonly expectedFetchCount?: number;
      readonly failProgressPublication?: boolean;
      readonly failTerminalPublication?: boolean;
      readonly resubmitAfterCompletion?: boolean;
    }) => {
      const scenarioIdentity = {
        ...identity,
        sessionId: input.sessionId ?? `${input.provider}-session`,
      };
      const submit = submitFor(scenarioIdentity);
      const finalResults: ClientTurnDisplayResult[] = [];
      const progressResults: ClientTurnProgress[] = [];
      let resolveProgress!: () => void;
      const progressReady = new Promise<void>((resolve) => {
        resolveProgress = resolve;
      });
      const gate = gatedResponse(input.first, input.rest);
      gates.push(gate);
      let providerStage = "peer-created";
      let fetchCount = 0;
      const selection = {
        accountId: "runtime-account",
        apiKey: input.apiKey,
        model: "synthetic-model",
      };
      const requestBodies: Record<string, unknown>[] = [];
      const requestUrls: string[] = [];
      const fetcher: typeof fetch = async (_url, init) => {
        fetchCount++;
        providerStage = `request-${fetchCount}`;
        const headers = new Headers(init?.headers);
        const header =
          input.provider === "responses"
            ? "authorization"
            : input.provider === "messages"
              ? "x-api-key"
              : "x-goog-api-key";
        expect(headers.get(header)).toBe(
          input.provider === "responses" ? `Bearer ${input.apiKey}` : input.apiKey,
        );
        const url = typeof _url === "string" ? _url : _url instanceof URL ? _url.href : _url.url;
        requestUrls.push(url);
        expect(url).toBe(
          input.provider === "generate-content"
            ? "https://generativelanguage.googleapis.com/v1beta/models/synthetic-model:streamGenerateContent?alt=sse"
            : url,
        );
        if (typeof init?.body === "string") {
          requestBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        if (fetchCount === 1 || input.provider !== "generate-content") return gate.response;
        const response = input.additionalResponses?.[fetchCount - 2];
        if (!response) throw new Error("GenerateContent fixture exceeded its request ceiling");
        return response;
      };
      const maxOutputTokens = input.maxOutputTokens ?? 128;
      const common = {
        submit,
        journal: openedJournal,
        maxModelRequests: input.maxModelRequests ?? 1,
        fetcher,
        publish: (result: ClientTurnDisplayResult) => {
          providerStage = `terminal-${result.status}`;
          finalResults.push(result);
          if (input.failTerminalPublication) throw new Error("synthetic presentation failure");
          return true;
        },
        publishProgress: (progress: ClientTurnProgress) => {
          providerStage = "progress-callback";
          progressResults.push(progress);
          resolveProgress();
          if (input.failProgressPublication) {
            throw new Error("synthetic progress presentation failure");
          }
          return true;
        },
      };
      const peer =
        input.provider === "responses"
          ? createRuntimeClientPeer({ ...common, selection })
          : input.provider === "messages"
            ? createRuntimeClientPeer({
                ...common,
                provider: "messages",
                selection,
                maxOutputTokens,
              })
            : createRuntimeClientPeer({
                ...common,
                provider: "generate-content",
                selection,
                maxOutputTokens,
              });
      peers.push(peer);
      selection.accountId = "mutated-account";
      selection.apiKey = "mutated-after-peer-binding";
      selection.model = "mutated-model";

      const sends = [
        peer.sendFrame(frame(`rpc-${input.sequenceId}`, input.sequenceId, scenarioIdentity)),
      ];
      if (input.duplicate) {
        sends.push(
          peer.sendFrame(
            frame(`rpc-${input.sequenceId}-duplicate`, input.sequenceId, scenarioIdentity),
          ),
        );
      }
      try {
        const terminalBeforeProgress = Promise.all(sends).then(
          () => {
            if (progressResults.length === 0) {
              throw new Error(
                `${input.provider} completed before progress: requests=${fetchCount}, terminal=${finalResults[0]?.status ?? "none"}`,
              );
            }
            return undefined;
          },
          (error: unknown) => {
            throw new Error(
              `${input.provider} submission failed before progress: requests=${fetchCount}, terminal=${finalResults[0]?.status ?? "none"}, cause=${error instanceof Error ? error.name : typeof error}`,
            );
          },
        );
        await beforeDeadline(
          Promise.race([progressReady, terminalBeforeProgress]),
          () =>
            `${input.provider} progress timed out: stage=${providerStage}, requests=${fetchCount}, terminal=${finalResults[0]?.status ?? "none"}`,
        );
        const progress = progressResults[0];
        expect(progress).toBeDefined();
        expect(finalResults).toEqual([]);
        expect(gate.released).toBe(false);
        if (!progress) throw new Error("progress callback was not captured");
        expect(progress.identity).toEqual(scenarioIdentity);
        expect(progress.clientId).toBe("client-a");
        expect(progress.submissionId).toBe(input.sequenceId);
        expect(progress.profileId).toBe("profile-a");
        expect(progress.actualExecution).toEqual(executions.get(input.sequenceId));
        expect(progress.actualExecution.runId).not.toBe(viewExecution.runId);
        expect(progress.actualExecution.generation).not.toBe(viewExecution.generation);
        expect(Object.keys(progress).toSorted()).toEqual(
          [
            "actualExecution",
            "clientId",
            "identity",
            "profileId",
            "sequence",
            "status",
            "submissionId",
            "text",
          ].toSorted(),
        );
        const receipt = await openedJournal.readSubmission({
          identity: scenarioIdentity,
          clientId: "client-a",
          submissionId: input.sequenceId,
        });
        expect(progress.sequence).toBe(receipt?.admissionSequence);
        expect(progress.text).toBe(input.expectedFirstProgress);

        gate.release();
        await Promise.all(sends);
        expect(fetchCount).toBe(input.expectedFetchCount ?? 1);
        expect(finalResults).toHaveLength(1);
        expect(finalResults[0]?.status).toBe(input.expectedStatus);
        const terminalText =
          finalResults[0] && "text" in finalResults[0] ? finalResults[0].text : undefined;
        expect(terminalText).toBe(input.expectedFinalText);
        expect(
          JSON.stringify([...progressResults, ...finalResults]).includes(
            input.fragmentedCredential ?? "sk-test-",
          ),
        ).toBe(false);
        expect(progressResults.some(({ text }) => text.includes("sk-test-"))).toBe(false);
        expect(fetchCount).toBe(input.expectedFetchCount ?? 1);
        const fetchCountBeforeReplay = fetchCount;
        if (input.resubmitAfterCompletion) {
          await peer.sendFrame(
            frame(`rpc-${input.sequenceId}-replay`, input.sequenceId, scenarioIdentity),
          );
        }
        expect(fetchCount).toBe(fetchCountBeforeReplay);
        return { finalResults, progressResults, requestBodies, requestUrls, fetchCount };
      } finally {
        gate.release();
        peer.dispose();
        await Promise.all(sends.map((send) => send.catch(() => undefined)));
      }
    };

    const responseText = "Responses visible answer";
    const response = responseFrames(responseText);
    const responseOutput = await runScenario({
      provider: "responses",
      sequenceId: "responses-sequence",
      apiKey: "synthetic-responses-key",
      expectedFirstProgress: responseText,
      expectedStatus: "completed",
      expectedFinalText: responseText,
      ...response,
      duplicate: true,
    });
    expect(responseOutput.finalResults[0]).toMatchObject({
      status: "completed",
      text: responseText,
    });

    const messagesText = "Messages visible answer";
    const messages = messagesFrames(messagesText, messagesText);
    const messagesOutput = await runScenario({
      provider: "messages",
      sequenceId: "messages-sequence",
      apiKey: "synthetic-messages-key",
      expectedFirstProgress: messagesText,
      expectedStatus: "completed",
      expectedFinalText: messagesText,
      ...messages,
    });
    expect(messagesOutput.finalResults[0]).toMatchObject({
      status: "completed",
      text: messagesText,
    });

    const apiKey = "sk-test-secret";
    const fragmented = messagesFrames("safe control sk-test-", "safe control sk-test-secret");
    await runScenario({
      provider: "messages",
      sequenceId: "credential-sequence",
      apiKey,
      expectedStatus: "reconciliation-required",
      expectedFirstProgress: "safe control ",
      ...fragmented,
      fragmentedCredential: apiKey,
    });

    const readCallPart = {
      functionCall: {
        id: "native-read-call",
        name: "read",
        args: { path: "allowed/notes.txt" },
      },
      thoughtSignature: "opaque-read-signature",
      partMetadata: { retain: "native metadata" },
    };
    const editCallPart = {
      functionCall: {
        name: "edit",
        args: {
          path: "allowed/notes.txt",
          expectedRevision: `sha256:${createHash("sha256").update("before\n").digest("hex")}`,
          replacement: "after\n",
        },
      },
      thoughtSignature: "opaque-edit-signature",
      partMetadata: { retain: "edit metadata" },
    };
    const generateContentText = "Approved file updated.";
    const generated = await runScenario({
      provider: "generate-content",
      sequenceId: "generate-content-sequence",
      sessionId: "generate-content-session",
      apiKey: "synthetic-generate-content-key",
      first: generateContentEvent([{ text: "GenerateContent " }]),
      rest: stringFragments(
        generateContentEvent(
          [
            { text: "visible before EOF " },
            {
              text: "private reasoning",
              thought: true,
              thoughtSignature: "private-thought-signature",
            },
            readCallPart,
          ],
          true,
        ),
      ),
      additionalResponses: [
        fragmentedResponse(generateContentEvent([editCallPart], true)),
        fragmentedResponse(
          generateContentEvent(
            [
              { text: generateContentText },
              {
                text: "private final thought",
                thought: true,
                thoughtSignature: "final-thought-signature",
              },
            ],
            true,
          ),
        ),
      ],
      duplicate: true,
      expectedFirstProgress: "GenerateContent ",
      expectedStatus: "completed",
      expectedFinalText: generateContentText,
      maxModelRequests: 3,
      maxOutputTokens: 64,
      expectedFetchCount: 3,
      failProgressPublication: true,
      failTerminalPublication: true,
      resubmitAfterCompletion: true,
    });
    expect(generated.finalResults).toHaveLength(1);
    expect(generated.progressResults.map(({ text }) => text)).toEqual([
      "GenerateContent ",
      "GenerateContent visible before EOF ",
      generateContentText,
    ]);
    expect(JSON.stringify(generated.progressResults)).not.toContain("private reasoning");
    expect(JSON.stringify(generated.progressResults)).not.toContain("private final thought");
    expect(JSON.stringify(generated.progressResults)).not.toContain("opaque-read-signature");
    expect(JSON.stringify(generated.progressResults)).not.toContain("private-thought-signature");
    expect(readFileSync(file, "utf8")).toBe("after\n");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      grantId: "workspace-access",
      path: "allowed/notes.txt",
      replacement: "after\n",
      execution: generated.progressResults[0]?.actualExecution,
    });
    expect(generated.requestUrls).toHaveLength(3);
    expect(generated.requestBodies).toHaveLength(3);
    expect(generated.requestBodies.map(({ generationConfig }) => generationConfig)).toEqual([
      { candidateCount: 1, maxOutputTokens: 64 },
      { candidateCount: 1, maxOutputTokens: 64 },
      { candidateCount: 1, maxOutputTokens: 64 },
    ]);
    expect(JSON.stringify(generated.requestBodies)).not.toContain("synthetic-generate-content-key");
    const readContinuation = generated.requestBodies[1]?.["contents"] as
      | Record<string, unknown>[]
      | undefined;
    expect(readContinuation).toHaveLength(3);
    expect(readContinuation?.[1]?.["parts"]).toEqual([
      { text: "GenerateContent " },
      { text: "visible before EOF " },
      { text: "private reasoning", thought: true, thoughtSignature: "private-thought-signature" },
      readCallPart,
    ]);
    expect(readContinuation?.[2]?.["parts"]).toMatchObject([
      {
        functionResponse: {
          id: "native-read-call",
          name: "read",
          response: { status: "completed", operation: "read", text: "before\n" },
        },
      },
    ]);
    const editContinuation = generated.requestBodies[2]?.["contents"] as
      | Record<string, unknown>[]
      | undefined;
    expect(editContinuation).toHaveLength(5);
    expect(editContinuation?.[3]?.["parts"]).toContainEqual(editCallPart);
    expect(editContinuation?.[4]?.["parts"]).toMatchObject([
      { functionResponse: { name: "edit", response: { status: "completed", operation: "edit" } } },
    ]);
    const editFunctionResponse = (
      editContinuation?.[4]?.["parts"] as
        | { readonly functionResponse?: Record<string, unknown> }[]
        | undefined
    )?.[0]?.functionResponse;
    expect(editFunctionResponse !== undefined && Object.hasOwn(editFunctionResponse, "id")).toBe(
      false,
    );

    const generatedKey = "sk-test-secret";
    const generatedRefusal = await runScenario({
      provider: "generate-content",
      sequenceId: "generate-content-credential-sequence",
      sessionId: "generate-content-credential-session",
      apiKey: generatedKey,
      first: generateContentEvent([{ text: "safe control sk-test-" }]),
      rest: stringFragments(generateContentEvent([{ text: "secret" }], true)),
      expectedFirstProgress: "safe control ",
      expectedStatus: "reconciliation-required",
      fragmentedCredential: generatedKey,
      maxOutputTokens: 64,
    });
    expect(generatedRefusal.finalResults).toMatchObject([{ status: "reconciliation-required" }]);
    expect(generatedRefusal.progressResults.map(({ text }) => text)).toEqual(["safe control "]);
  } finally {
    for (const gate of gates) gate.release();
    for (const peer of peers) peer.dispose();
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
