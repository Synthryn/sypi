import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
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
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/conversation.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";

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

function submitFrame(sequenceId: string, text: string, sessionId = identity.sessionId): Uint8Array {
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

function syntheticResponse(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
    if (item["type"] === "message" && Array.isArray(item["content"])) {
      for (const [contentIndex, part] of item["content"].entries()) {
        if (part === null || typeof part !== "object" || Array.isArray(part)) continue;
        if (part["type"] !== "output_text" || typeof part["text"] !== "string") continue;
        events.push({
          type: "response.output_text.delta",
          response_id: responseId,
          output_index: outputIndex,
          content_index: contentIndex,
          item_id: item["id"],
          delta: part["text"],
        });
      }
    }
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

it.each([
  { label: "literal refusal", apiKey: "synthetic-selected-key", stopped: false },
  { label: "escaped refusal", apiKey: 'synthetic-"selected\\key', stopped: false },
  { label: "literal stopped refusal", apiKey: "synthetic-selected-key", stopped: true },
  { label: "escaped stopped refusal", apiKey: 'synthetic-"selected\\key', stopped: true },
])(
  "admitted Responses credential refusals preserve only safe stopped text without tool effects or retry: $label",
  async ({ apiKey, stopped }) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-credential-responses-"));
    let journal: OpenJournal | undefined;
    try {
      const workspace = join(temporary, "workspace");
      mkdirSync(join(workspace, "allowed"), { recursive: true });
      const file = join(workspace, "allowed", "notes.txt");
      writeFileSync(file, "unchanged");
      journal = await openJournal(join(temporary, "journal.sqlite"));
      const persistedRecords: ConversationRecord[] = [];
      const appendRecord = journal.conversation.appendRecord.bind(journal.conversation);
      journal.conversation.appendRecord = async (record) => {
        const persisted = await appendRecord(record);
        persistedRecords.push(persisted);
        return persisted;
      };
      let approvals = 0;
      const runtime = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        policy: {
          grants: [{ id: "workspace", directory: "allowed", operations: ["read", "edit"] }],
        },
        owner: {
          requestEdit: async () => {
            approvals++;
            return { approvalId: "approval" };
          },
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
        profiles: profiles(),
        journal,
      });
      const submit = createClientSubmitHandler({
        runtime,
        trusted: { identity, clientId: "client", execution },
      });
      const admittedResult = await submit(submitFrame("refused", "Read notes"));
      if (!admittedResult.admitted) throw new Error("fixture was not admitted");
      let requests = 0;
      const controller = new AbortController();
      const turn = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(journal, admittedResult.admitted),
        journal,
        selection: { accountId: "account", apiKey, model: "model" },
        maxModelRequests: 3,
        ...(stopped ? { signal: controller.signal } : {}),
        fetcher: async () => {
          requests++;
          if (stopped) controller.abort();
          return syntheticResponse("credential-response", [
            {
              id: "received-message",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "Safe received text" }],
            },
            {
              id: "call-item",
              type: "function_call",
              call_id: "call",
              name: "edit",
              arguments: JSON.stringify({
                path: "allowed/notes.txt",
                expectedRevision: "sha256:" + "0".repeat(64),
                replacement: apiKey,
              }),
            },
          ]);
        },
      });
      expect(turn).toMatchObject(
        stopped
          ? { status: "stopped", toolResults: [] }
          : { status: "reconciliation-required", reason: "provider-outcome", toolResults: [] },
      );
      expect(turn.responses[0]).toMatchObject({
        status: "unknown",
        text: "Safe received text",
        events: [],
        toolCalls: [],
        error: { kind: "protocol", reason: "credential-reflected-in-response" },
      });
      expect(JSON.stringify(turn)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
      expect(requests).toBe(1);
      expect(approvals).toBe(0);
      expect(readFileSync(file, "utf8")).toBe("unchanged");
      const receipt = await journal.readSubmission(admittedResult.admitted.admission.scope);
      expect(receipt?.effects).toHaveLength(1);
      const scope = { ...admittedResult.admitted.admission.scope, profileId: "profile-a" };
      expect(receipt?.effects[0]).toMatchObject({ outcome: null, recovery: "outcome-unknown" });
      expect(await journal.conversation.readLatestAssistantText(scope)).toBe(
        stopped ? "Safe received text" : undefined,
      );
      expect(
        persistedRecords
          .filter((record) => record.kind === "assistant-message")
          .map((record) => ({ content: record.content, opaque: record.provider?.opaque })),
      ).toEqual(
        stopped
          ? [
              {
                content: { text: "Safe received text" },
                opaque: [{ role: "assistant", content: "Safe received text" }],
              },
            ]
          : [],
      );
      expect(JSON.stringify(persistedRecords)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
      await expect(
        journal.conversation.captureRequestCut({
          ...scope,
          requestId: "inspect-refusal",
          providerId: "responses",
          accountBindingId: "account",
        }),
      ).rejects.toThrow(
        stopped
          ? "completed conversation submissions cannot start another request"
          : "conversation request cut cannot include an unknown effect outcome",
      );
      const safeSubmit = createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: "safe-session" },
          clientId: "client",
          execution,
        },
      });
      const next = await safeSubmit(submitFrame("safe", "Continue safely", "safe-session"));
      if (!next.admitted) throw new Error("continuation fixture was not admitted");
      let safeRequests = 0;
      const safeController = new AbortController();
      const benignCall: ControlObject = {
        id: "safe-tool",
        type: "function_call",
        call_id: "safe-call",
        name: "read",
        arguments: JSON.stringify({ path: "allowed/notes.txt" }),
      };
      const safe = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(journal, next.admitted),
        journal,
        selection: { accountId: "account", apiKey, model: "model" },
        maxModelRequests: 2,
        ...(stopped ? { signal: safeController.signal } : {}),
        fetcher: async (_url, init) => {
          safeRequests++;
          if (typeof init?.body !== "string") throw new Error("request body missing");
          const body = JSON.parse(init.body) as { input: Record<string, unknown>[] };
          if (safeRequests === 1) return syntheticResponse("safe-tool-response", [benignCall]);
          expect(body.input).toContainEqual(benignCall);
          expect(body.input).toContainEqual({
            type: "function_call_output",
            call_id: "safe-call",
            output: expect.any(String),
          });
          if (stopped) safeController.abort();
          return syntheticResponse("safe-response", [
            {
              id: "safe-message",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: "Safe continuation",
                  annotations: [{ source: "native" }],
                },
              ],
            },
          ]);
        },
      });
      expect(safeRequests).toBe(2);
      expect(safe).toMatchObject(
        stopped ? { status: "stopped" } : { status: "completed", text: "Safe continuation" },
      );
      expect(safe.toolResults).toMatchObject([
        {
          callId: "safe-call",
          result: { status: "completed", operation: "read", text: "unchanged" },
        },
      ]);
      expect(
        await journal.conversation.readLatestAssistantText({
          ...next.admitted.admission.scope,
          profileId: "profile-a",
        }),
      ).toBe("Safe continuation");
    } finally {
      await journal?.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
