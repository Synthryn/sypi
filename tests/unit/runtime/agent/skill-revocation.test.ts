import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  RuntimeFileExecutionOwner,
  type RuntimeFileExecutionResult,
} from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  openJournal,
  type JournalEffect,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { runAdmittedBedrockConverseFileLoop } from "../../../../packages/runtime/src/agent/bedrock-file-turn.ts";

type Provider = "responses" | "messages" | "chat-completions" | "generate-content" | "bedrock";
type Admitted = Extract<RuntimeFileExecutionResult, { status: "admitted" }>;
const guidance = "Use the captured reader guidance.";
const note = "Preserve this completed read.\n";
const args = { path: "allowed/notes.txt" };
const apiKey = "synthetic-dispatch-fence-key";

function sse(events: readonly ControlObject[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function bedrockFrame(type: string, value: ControlObject): Uint8Array {
  const headers = [
    [":message-type", "event"],
    [":event-type", type],
    [":content-type", "application/json"],
  ].map(([name, text]) => {
    if (name === undefined || text === undefined) throw new Error("event header is missing");
    const key = new TextEncoder().encode(name);
    const content = new TextEncoder().encode(text);
    const header = new Uint8Array(4 + key.length + content.length);
    header[0] = key.length;
    header.set(key, 1);
    header[1 + key.length] = 7;
    new DataView(header.buffer).setUint16(2 + key.length, content.length, false);
    header.set(content, 4 + key.length);
    return header;
  });
  const headerBytes = Buffer.concat(headers);
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const frame = new Uint8Array(16 + headerBytes.length + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerBytes.length, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerBytes.length);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}

function providerResponse(provider: Provider, read: boolean): Response {
  if (provider === "responses") {
    const item: ControlObject = read
      ? {
          id: "read-item",
          type: "function_call",
          call_id: "read-call",
          name: "read",
          arguments: JSON.stringify(args),
        }
      : {
          id: "text-item",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Finished." }],
        };
    return sse([
      { type: "response.output_item.added", response_id: "response", output_index: 0, item },
      ...(read
        ? [
            {
              type: "response.function_call_arguments.done",
              response_id: "response",
              output_index: 0,
              item_id: "read-item",
              arguments: JSON.stringify(args),
            },
          ]
        : []),
      { type: "response.output_item.done", response_id: "response", output_index: 0, item },
      {
        type: "response.completed",
        response_id: "response",
        response: { id: "response", status: "completed", output: [item] },
      },
    ]);
  }
  if (provider === "messages") {
    return sse([
      {
        type: "message_start",
        message: {
          type: "message",
          id: "message",
          model: "fixture-model",
          role: "assistant",
          content: [],
          usage: { input_tokens: 1 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: read
          ? { type: "tool_use", id: "read-call", name: "read", input: args }
          : { type: "text", text: "Finished." },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: read ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]);
  }
  if (provider === "chat-completions") {
    const event: ControlObject = {
      id: "chat-response",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture-model",
      choices: [
        {
          index: 0,
          delta: read
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: "read-call",
                    type: "function",
                    function: { name: "read", arguments: JSON.stringify(args) },
                  },
                ],
              }
            : { role: "assistant", content: "Finished." },
          finish_reason: read ? "tool_calls" : "stop",
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }
  if (provider === "generate-content") {
    return sse([
      {
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: read
                ? [{ functionCall: { id: "read-call", name: "read", args } }]
                : [{ text: "Finished." }],
            },
            finishReason: "STOP",
          },
        ],
      },
    ]);
  }
  const events: [string, ControlObject][] = [["messageStart", { role: "assistant" }]];
  if (read) {
    events.push(
      [
        "contentBlockStart",
        { contentBlockIndex: 0, start: { toolUse: { toolUseId: "read-call", name: "read" } } },
      ],
      [
        "contentBlockDelta",
        { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify(args) } } },
      ],
    );
  } else {
    events.push(["contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Finished." } }]);
  }
  events.push(
    ["contentBlockStop", { contentBlockIndex: 0 }],
    ["messageStop", { stopReason: read ? "tool_use" : "end_turn" }],
    ["metadata", { usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }],
  );
  const bytes = Buffer.concat(events.map(([type, value]) => bedrockFrame(type, value)));
  return new Response(new Uint8Array(bytes), {
    headers: { "content-type": "application/vnd.amazon.eventstream" },
  });
}

function runLoop(
  provider: Provider,
  admitted: Admitted,
  journal: OpenJournal,
  fetcher: typeof fetch,
) {
  const common = { admitted, journal, fetcher, maxModelRequests: 2, maxOutputTokens: 128 };
  const selection = { accountId: "fixture-account", apiKey, model: "fixture-model" };
  switch (provider) {
    case "responses":
      return runAdmittedResponsesFileLoop({ ...common, selection });
    case "messages":
      return runAdmittedMessagesFileLoop({ ...common, selection });
    case "chat-completions":
      return runAdmittedChatCompletionsFileLoop({ ...common, selection });
    case "generate-content":
      return runAdmittedGenerateContentFileLoop({ ...common, selection });
    case "bedrock":
      return runAdmittedBedrockConverseFileLoop({
        ...common,
        selection: { ...selection, region: "us-east-1", model: "amazon.nova-lite-v1:0" },
      });
  }
}

it("native dispatch refuses revoked Skill authority after persisted intent", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skill-dispatch-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(join(workspace, "allowed", "reader"), { recursive: true });
  writeFileSync(
    join(workspace, "allowed", "reader", "SKILL.md"),
    `---\nname: reader\ndescription: Read a note.\n---\n${guidance}\n`,
  );
  writeFileSync(join(workspace, "allowed", "notes.txt"), note);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  try {
    const profiles = new ProfileDraftCatalog({
      profiles: new Map<string, ProfileEntry>([
        [
          "profile",
          {
            status: "available",
            definition: {
              id: "profile",
              displayName: "Profile",
              revision: "saved:1",
              sections: {},
            },
          },
        ],
      ]),
      schemas: {
        authReferences: { kind: "object", fields: {} },
        appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
        permissionRequests: { kind: "object", fields: {} },
        pluginConfiguration: { kind: "namespaces" },
      },
      builtin: {
        revision: "builtin:1",
        sections: {
          authReferences: {},
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    let scenarioCounter = 0;
    const exercise = async (
      provider: Provider,
      mode:
        | "permitted"
        | "revoked"
        | "empty"
        | "unavailable"
        | "restored"
        | "missing-predicate"
        | "owner-unavailable"
        | "conflicting-result"
        | "existing-intent",
    ) => {
      const scope = {
        identity: {
          runtimeId: "runtime",
          historyId: "history",
          sessionId: `session-${++scenarioCounter}`,
        },
        clientId: "client",
        submissionId: "submission",
      };
      let revoked = false;
      let authorityUnavailable = false;
      const owner: ManagedFileOwnerPort = {
        requestEdit: async () => undefined,
        isRevoked: () => revoked,
        isRevokedNow: (...ids) => {
          if (authorityUnavailable) throw new Error("trusted authority unavailable");
          return revoked && ids.includes("skill-read");
        },
      };
      const runtime = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        journal,
        profiles,
        owner,
        selectedSkillIds: mode === "empty" ? [] : [mode === "unavailable" ? "missing" : "reader"],
        policy: { grants: [{ id: "skill-read", directory: "allowed", operations: ["read"] }] },
      });
      const captured = await runtime.submit({
        scope,
        profileId: "profile",
        message: { text: "Read the note." },
      });
      if (captured.status !== "admitted") throw new Error("fixture admission failed");
      const admitted = { ...captured, skillInstructions: { ...captured.skillInstructions } };
      if (mode === "restored") Reflect.deleteProperty(admitted, "skillInstructions");
      const held = !["permitted", "empty", "unavailable", "restored"].includes(mode);
      let signalPersisted!: () => void;
      let releaseIntent!: () => void;
      const persisted = new Promise<void>((resolve) => {
        signalPersisted = resolve;
      });
      const released = new Promise<void>((resolve) => {
        releaseIntent = resolve;
      });
      let pendingId: string | undefined;
      const providerEffectIds: string[] = [];
      let earlierEffects: readonly JournalEffect[] = [];
      const dispatchJournal: OpenJournal = {
        ...journal,
        recordIntent: async (intentScope, effectId, operation) => {
          const receipt = await journal.recordIntent(intentScope, effectId, operation);
          const providerIntent =
            operation !== null &&
            typeof operation === "object" &&
            !Array.isArray(operation) &&
            "accountId" in operation &&
            operation["accountId"] === "fixture-account";
          if (providerIntent) providerEffectIds.push(effectId);
          if (held && providerIntent && providerEffectIds.length === 2) {
            if (!receipt.created) throw new Error("barrier intent already existed");
            pendingId = effectId;
            earlierEffects = receipt.submission.effects.filter(
              (effect) => effect.effectId !== effectId,
            );
            signalPersisted();
            await released;
            if (mode === "existing-intent") {
              return journal.recordIntent(intentScope, effectId, operation);
            }
          }
          return receipt;
        },
      };
      const requests: string[] = [];
      const fetcher: typeof fetch = async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("provider body missing");
        requests.push(init.body);
        return providerResponse(provider, mode !== "empty" && requests.length === 1);
      };
      const running = runLoop(provider, admitted, dispatchJournal, fetcher);
      let preBarrierRequests: readonly string[] = [];
      if (held) {
        try {
          await Promise.race([
            persisted,
            running.then(() => {
              throw new Error("loop ended before persisted intent barrier");
            }),
          ]);
          preBarrierRequests = [...requests];
          if (mode === "missing-predicate")
            Reflect.deleteProperty(admitted.skillInstructions, "hasCurrentAuthority");
          else if (mode === "owner-unavailable") authorityUnavailable = true;
          else revoked = true;
          if (mode === "conflicting-result") {
            if (!pendingId) throw new Error("persisted request ID missing");
            await journal.recordResult(scope, pendingId, "completed");
          }
        } catch (error) {
          releaseIntent();
          await running;
          throw error;
        } finally {
          releaseIntent();
        }
      }
      const turn = await running;
      const saved = await journal.readSubmission(scope);
      return {
        turn,
        requests,
        saved,
        preBarrierRequests,
        providerEffectIds,
        earlierEffects,
        earlierSavedEffects: saved?.effects.filter((effect) => effect.effectId !== pendingId),
        pendingEffect: saved?.effects.find((effect) => effect.effectId === pendingId),
        responses: "messages" in turn ? turn.messages : turn.responses,
      };
    };
    const providers = [
      "responses",
      "messages",
      "chat-completions",
      "generate-content",
      "bedrock",
    ] as const;
    for (const provider of providers) {
      const permitted = await exercise(provider, "permitted");
      expect(permitted.turn.status).toBe("completed");
      expect(permitted.requests).toHaveLength(2);
      for (const body of permitted.requests) expect(body).toContain(guidance);
      expect(permitted.providerEffectIds).toHaveLength(2);
      expect(permitted.turn.toolResults).toMatchObject([
        { callId: "read-call", result: { status: "completed", operation: "read", text: note } },
      ]);
      expect(permitted.saved?.effects).toHaveLength(3);
      expect(permitted.saved?.effects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            effectId: permitted.providerEffectIds[0],
            outcome: "completed",
          }),
          expect.objectContaining({ effectId: "read-call", outcome: "completed" }),
          expect.objectContaining({
            effectId: permitted.providerEffectIds[1],
            outcome: "completed",
          }),
        ]),
      );
    }
    const recordedResult = expect.any(String);
    const cancelled = {
      status: "context-unavailable",
      outcome: "cancelled",
      resultSequence: recordedResult,
    };
    const blockedScenarios = [
      ...providers.map((provider) => ({ provider, mode: "revoked" as const, ...cancelled })),
      { provider: "responses", mode: "missing-predicate", ...cancelled },
      { provider: "responses", mode: "owner-unavailable", ...cancelled },
      {
        provider: "responses",
        mode: "conflicting-result",
        status: "reconciliation-required",
        outcome: "completed",
        resultSequence: recordedResult,
      },
      {
        provider: "responses",
        mode: "existing-intent",
        status: "reconciliation-required",
        outcome: null,
        resultSequence: null,
      },
    ] as const;
    // test-lint-allow vacuous-universal: blockedScenarios is a fixed literal list.
    for (const scenario of blockedScenarios) {
      const refused = await exercise(scenario.provider, scenario.mode);
      expect(refused.preBarrierRequests).toHaveLength(1);
      expect(refused.preBarrierRequests[0]).toContain(guidance);
      expect(refused.providerEffectIds).toHaveLength(2);
      expect(refused.earlierEffects).toHaveLength(2);
      expect(refused.earlierEffects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ effectId: refused.providerEffectIds[0], outcome: "completed" }),
          expect.objectContaining({ effectId: "read-call", outcome: "completed" }),
        ]),
      );
      expect(refused.turn).toMatchObject({
        status: scenario.status,
        toolResults: [
          { callId: "read-call", result: { status: "completed", operation: "read", text: note } },
        ],
      });
      expect(refused.requests).toHaveLength(1);
      expect(refused.responses).toMatchObject([{ status: "completed" }]);
      expect(refused.earlierSavedEffects).toEqual(refused.earlierEffects);
      expect(refused.pendingEffect).toMatchObject({
        effectId: refused.providerEffectIds[1],
        outcome: scenario.outcome,
        resultSequence: scenario.resultSequence,
      });
    }
    for (const mode of ["unavailable", "restored"] as const) {
      const refused = await exercise("responses", mode);
      expect(refused.turn.status).toBe("context-unavailable");
      expect(refused.requests).toEqual([]);
      expect(refused.saved?.effects).toEqual([]);
    }
    const empty = await exercise("responses", "empty");
    expect(empty.turn.status).toBe("completed");
    expect(empty.requests).toHaveLength(1);
    expect(empty.requests[0]).not.toContain(guidance);
    expect(empty.providerEffectIds).toHaveLength(1);
    expect(empty.turn.toolResults).toEqual([]);
    expect(empty.saved?.effects).toMatchObject([
      { effectId: empty.providerEffectIds[0], outcome: "completed" },
    ]);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 8000);
