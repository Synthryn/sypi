import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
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
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  JournalConflictError,
  openJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";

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

function isControlObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function submissionStatus(submissionResponse: Uint8Array | undefined): string {
  if (!submissionResponse) throw new Error("client submit handler omitted its response");
  const envelope = parseRpcEnvelope(submissionResponse);
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error("client submit did not return a successful response");
  }
  if (!isControlObject(envelope.result)) throw new Error("client submit status was malformed");
  const status = envelope.result["status"];
  if (typeof status !== "string") throw new Error("client submit status was missing");
  return status;
}

function response(
  contentEvents: readonly ControlObject[],
  hasTool: boolean,
  onCancel?: () => void,
): Response {
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        role: "assistant",
        id: "safe-message",
        model: "messages-model",
        content: [],
        usage: { input_tokens: 3 },
      },
    },
    ...contentEvents,
    {
      type: "message_delta",
      delta: { stop_reason: hasTool ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ];
  const wire = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(
    onCancel === undefined
      ? wire
      : new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new TextEncoder().encode(wire));
          },
          // Protocol refusal cancels the reader after constructing its safe failure projection.
          cancel: onCancel,
        }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it.each(["refused", "stopped-refusal", "safe"] as const)(
  "admitted Messages credential boundary: %s",
  async (scenario) => {
    const reflected = scenario !== "safe";
    const stopped = scenario === "stopped-refusal";
    const controller = new AbortController();
    const safePrefix = "Safe visible answer.";
    let cancellations = 0;
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-credential-messages-"));
    const workspace = join(temporary, "workspace");
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    const file = join(workspace, "allowed", "notes.txt");
    writeFileSync(file, "safe file contents\n");
    const journal = await openJournal(join(temporary, "journal.sqlite"));
    try {
      let approvals = 0;
      const runtime = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        policy: { grants: [{ id: "files", directory: "allowed", operations: ["read", "edit"] }] },
        owner: {
          requestEdit: async () => {
            approvals++;
            return { approvalId: "safe-approval" };
          },
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
        profiles: profiles(),
        journal,
      });
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: "credential-session" },
          clientId: "credential-client",
          execution,
        },
      })(
        encodeRpcRequest("client.session.submit", "fixture-submit", {
          sequenceId: "credential-turn",
          payload: { text: "read notes" },
          selectionRevision: issueClientSelectionToken({
            identity: { ...identity, sessionId: "credential-session" },
            clientId: "credential-client",
            execution,
          }),
        }),
      );
      expect(submissionStatus(submitted.response)).toBe("admitted");
      const admitted = submitted.admitted;
      if (!admitted) throw new Error("submission omitted admission");
      const apiKey = "synthetic-selected-key";
      let requests = 0;
      const bodies: ControlObject[] = [];
      const turn = await runAdmittedMessagesFileLoop({
        admitted: await startAdmitted(journal, admitted),
        journal,
        selection: { accountId: "safe-account", model: "messages-model", apiKey },
        maxModelRequests: 2,
        maxOutputTokens: 32,
        signal: controller.signal,
        fetcher: async (_url, init) => {
          requests++;
          if (typeof init?.body !== "string") throw new Error("request omitted serialized body");
          bodies.push(JSON.parse(init.body) as ControlObject);
          if (requests === 2)
            return response(
              [
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "Read safely." },
                },
                { type: "content_block_stop", index: 0 },
              ],
              false,
            );
          const input = JSON.stringify(
            reflected
              ? {
                  path: "allowed/notes.txt",
                  expectedRevision: "sha256:" + "0".repeat(64),
                  replacement: apiKey,
                }
              : { path: "allowed/notes.txt", range: null },
          );
          const split = reflected ? input.indexOf("selected-key") : input.length / 2;
          const toolIndex = stopped ? 1 : 0;
          return response(
            [
              ...(stopped
                ? [
                    {
                      type: "content_block_start",
                      index: 0,
                      content_block: { type: "text", text: safePrefix },
                    },
                    { type: "content_block_stop", index: 0 },
                  ]
                : []),
              {
                type: "content_block_start",
                index: toolIndex,
                content_block: {
                  type: "tool_use",
                  id: "safe-call",
                  name: reflected ? "edit" : "read",
                  input: {},
                },
              },
              {
                type: "content_block_delta",
                index: toolIndex,
                delta: { type: "input_json_delta", partial_json: input.slice(0, split) },
              },
              {
                type: "content_block_delta",
                index: toolIndex,
                delta: { type: "input_json_delta", partial_json: input.slice(split) },
              },
              { type: "content_block_stop", index: toolIndex },
              ...(!reflected
                ? [
                    {
                      type: "content_block_start",
                      index: 1,
                      content_block: {
                        type: "thinking",
                        thinking: "safe ",
                        signature: "safe-signature",
                      },
                    },
                    {
                      type: "content_block_delta",
                      index: 1,
                      delta: { type: "thinking_delta", thinking: "thought" },
                    },
                    { type: "content_block_stop", index: 1 },
                  ]
                : []),
            ],
            true,
            stopped
              ? () => {
                  cancellations++;
                  controller.abort();
                }
              : undefined,
          );
        },
      });
      expect(cancellations).toBe(stopped ? 1 : 0);
      expect(controller.signal.aborted).toBe(stopped);
      expect(requests).toBe(reflected ? 1 : 2);
      expect(approvals).toBe(0);
      expect(readFileSync(file, "utf8")).toBe("safe file contents\n");
      expect(turn.status).toBe(
        stopped ? "stopped" : reflected ? "reconciliation-required" : "completed",
      );
      expect(turn.toolResults).toHaveLength(reflected ? 0 : 1);
      expect(turn.toolResults).toMatchObject(
        reflected
          ? []
          : [
              {
                callId: "safe-call",
                result: { status: "completed", operation: "read", text: "safe file contents\n" },
              },
            ],
      );
      const database = new DatabaseSync(join(temporary, "journal.sqlite"), { readOnly: true });
      let records: Record<string, SQLOutputValue>[];
      try {
        records = database
          .prepare("SELECT kind, content_json, opaque_json FROM conversation_records_v1")
          .all();
      } finally {
        database.close();
      }
      expect(records.filter((record) => record["kind"] === "assistant-message")).toHaveLength(
        stopped ? 1 : reflected ? 0 : 2,
      );
      const assistantRecords = records.filter((record) => record["kind"] === "assistant-message");
      const stoppedHistory = stopped
        ? assistantRecords.map((record) => ({
            content: JSON.parse(String(record["content_json"])),
            opaque: JSON.parse(String(record["opaque_json"])),
          }))
        : [];
      expect(stoppedHistory).toEqual(
        stopped
          ? [{ content: { text: safePrefix }, opaque: [{ type: "text", text: safePrefix }] }]
          : [],
      );
      expect(stopped && JSON.stringify(records).includes("safe-call")).toBe(false);
      expect(stopped && JSON.stringify(records).includes("replacement")).toBe(false);
      const submission = await journal.readSubmission(admitted.admission.scope);
      let cutError: unknown;
      if (reflected) {
        try {
          await journal.conversation.captureRequestCut({
            ...admitted.admission.scope,
            profileId: admitted.admission.profileId,
            requestId: "credential-inspection",
            providerId: "anthropic-messages",
            accountBindingId: "safe-account",
          });
        } catch (error) {
          cutError = error;
        }
      }
      expect(reflected ? turn.messages[0] : {}).toMatchObject(
        reflected
          ? {
              status: "unknown",
              error: { kind: "protocol", reason: "credential-reflected-in-response" },
              toolCalls: [],
            }
          : {},
      );
      expect(reflected ? submission?.recovery : null).toBe(reflected ? "outcome-unknown" : null);
      expect(reflected ? submission?.effects : []).toHaveLength(reflected ? 1 : 0);
      expect(reflected ? submission?.effects[0] : {}).toMatchObject(
        reflected ? { outcome: null, recovery: "outcome-unknown" } : {},
      );
      expect(cutError instanceof JournalConflictError).toBe(reflected);
      expect(JSON.stringify(records)).not.toContain(apiKey);
      expect(JSON.stringify(turn)).not.toContain(apiKey);
      expect((JSON.stringify(bodies[1]?.["messages"]) ?? "").includes("safe file contents")).toBe(
        !reflected,
      );
      const history = JSON.stringify(bodies[1]?.["messages"]) ?? "";
      expect(history.includes('"thinking":"safe thought"')).toBe(!reflected);
      expect(history.includes('"signature":"safe-signature"')).toBe(!reflected);
      expect(JSON.stringify(records).includes("safe thought")).toBe(!reflected);
      expect(records.filter((record) => record["kind"] === "tool-result")).toHaveLength(
        reflected ? 0 : 1,
      );
    } finally {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
