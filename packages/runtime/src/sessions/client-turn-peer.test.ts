import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { encodeRpcRequest } from "../../../protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileDefinition, ProfileEntry, SectionSchemas } from "../profiles/resolve.ts";
import type { ManagedFileOwnerPort } from "../tools/managed-files.ts";
import { openJournal, type Journal } from "../storage/journal.ts";
import { createClientSubmitHandler } from "./client-submit.ts";
import { RuntimeFileExecutionOwner } from "./file-execution.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
  type ClientTurnProgress,
} from "./client-turn-peer.ts";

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

function frame(rpcId: string, sequenceId: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", rpcId, {
    sequenceId,
    payload: { text: "Show the selected live response." },
    execution: viewExecution,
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

function gatedResponse(first: string, rest: string): GatedResponse {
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
      controller.enqueue(encoder.encode(rest));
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

function beforeDeadline<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("provider progress did not arrive")), 4_000);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

it("client turn progress precedes completion without leaking credentials", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-client-turn-peer-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  mkdirSync(allowed, { recursive: true });
  let journal: Journal | undefined;
  const gates: GatedResponse[] = [];
  const peers: Array<ReturnType<typeof createRuntimeClientPeer>> = [];
  try {
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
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
    const baseSubmit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-a", execution: viewExecution },
    });
    const executions = new Map<string, unknown>();
    const submit = async (request: Uint8Array) => {
      const result = await baseSubmit(request);
      if (result.admitted) {
        executions.set(result.admitted.admission.scope.submissionId, result.admitted.execution);
      }
      return result;
    };

    const runScenario = async (input: {
      readonly provider: "responses" | "messages";
      readonly sequenceId: string;
      readonly apiKey: string;
      readonly first: string;
      readonly rest: string;
      readonly duplicate?: boolean;
      readonly expectedFirstProgress: string;
      readonly expectedStatus: ClientTurnDisplayResult["status"];
      readonly expectedFinalText?: string;
      readonly fragmentedCredential?: string;
    }) => {
      const finalResults: ClientTurnDisplayResult[] = [];
      const progressResults: ClientTurnProgress[] = [];
      let resolveProgress!: () => void;
      const progressReady = new Promise<void>((resolve) => {
        resolveProgress = resolve;
      });
      const gate = gatedResponse(input.first, input.rest);
      gates.push(gate);
      let fetchCount = 0;
      const selection = {
        accountId: "runtime-account",
        apiKey: input.apiKey,
        model: "synthetic-model",
      };
      const fetcher: typeof fetch = async (_url, init) => {
        fetchCount++;
        const headers = new Headers(init?.headers);
        expect(headers.get(input.provider === "responses" ? "authorization" : "x-api-key")).toBe(
          input.provider === "responses" ? `Bearer ${input.apiKey}` : input.apiKey,
        );
        return gate.response;
      };
      const common = {
        submit,
        journal: openedJournal,
        maxModelRequests: 1,
        fetcher,
        publish: (result: ClientTurnDisplayResult) => {
          finalResults.push(result);
          return true;
        },
        publishProgress: (progress: ClientTurnProgress) => {
          progressResults.push(progress);
          resolveProgress();
          return true;
        },
      };
      const peer =
        input.provider === "responses"
          ? createRuntimeClientPeer({ ...common, selection })
          : createRuntimeClientPeer({
              ...common,
              provider: "messages",
              selection,
              maxOutputTokens: 128,
            });
      peers.push(peer);
      selection.apiKey = "mutated-after-peer-binding";

      const sends = [peer.sendFrame(frame(`rpc-${input.sequenceId}`, input.sequenceId))];
      if (input.duplicate) {
        sends.push(peer.sendFrame(frame(`rpc-${input.sequenceId}-duplicate`, input.sequenceId)));
      }
      try {
        await beforeDeadline(progressReady);
        const progress = progressResults[0];
        expect(progress).toBeDefined();
        expect(finalResults).toEqual([]);
        expect(gate.released).toBe(false);
        if (!progress) throw new Error("progress callback was not captured");
        expect(progress.identity).toEqual(identity);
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
          identity,
          clientId: "client-a",
          submissionId: input.sequenceId,
        });
        expect(progress.sequence).toBe(receipt?.admissionSequence);
        expect(progress.text).toBe(input.expectedFirstProgress);

        gate.release();
        await Promise.all(sends);
        expect(fetchCount).toBe(1);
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
        return { finalResults, progressResults };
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
  } finally {
    for (const gate of gates) gate.release();
    for (const peer of peers) peer.dispose();
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
