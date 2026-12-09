import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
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
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";

import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";

/** The built-in base leads the request as a system message; these tests pin the rest of the history. */
const withoutBase = (body: Record<string, unknown>): Record<string, unknown> => {
  const messages = body["messages"];
  return Array.isArray(messages) &&
    (messages[0] as { role?: string } | undefined)?.role === "system"
    ? { ...body, messages: messages.slice(1) }
    : body;
};

const identity = { runtimeId: "runtime-chat", historyId: "history-chat" };
const execution: ExecutionIdentity = {
  profileId: "profile-chat",
  runId: "run-chat",
  generation: "generation-chat",
  configRevision: "revision-chat",
};
const selection = {
  accountId: "chat-account-31",
  apiKey: "private-chat-key-31",
  model: "chat-model-31",
} as const;
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Chat Profile",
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

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as Record<string, unknown>;
}

async function admit(
  runtime: RuntimeFileExecutionOwner,
  sequenceId: string,
  sessionId: string,
): Promise<
  NonNullable<Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]>
> {
  const submitted = await createClientSubmitHandler({
    runtime,
    trusted: {
      identity: { ...identity, sessionId },
      clientId: "client-chat",
      execution,
    },
  })(
    encodeRpcRequest("client.session.submit", "fixture-submit", {
      sequenceId: sequenceId,
      payload: { text: "Read the note and check the requested commands." },
      selectionRevision: issueClientSelectionToken({
        identity: { ...identity, sessionId },
        clientId: "client-chat",
        execution,
      }),
    }),
  );
  if (!submitted.response) throw new Error("client submit handler omitted its response");
  const response = parseRpcEnvelope(submitted.response);
  if (
    response.kind !== "response" ||
    "error" in response ||
    !object(response.result)["status"] ||
    !submitted.admitted
  ) {
    throw new Error("client submission was not admitted");
  }
  return submitted.admitted;
}
function revision(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function sse(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function chatChunk(choice: ControlObject, id: string): ControlObject {
  return {
    id,
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "provider-reported-model",
    choices: [choice],
  };
}
function stream(chunks: readonly ControlObject[]): Response {
  return new Response([...chunks.map(sse), "data: [DONE]\n\n"].join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function record(value: ControlValue | undefined): Record<string, unknown> {
  return object(value);
}

it("StepFun admitted tools preserve reasoning, authority, pairing and replay isolation", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stepfun-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "StepFun fixture note\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => undefined,
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }] },
      owner,
      profiles: profiles(),
      journal,
    });
    const admitted = await admit(runtime, "stepfun-read-and-deny", "session-stepfun-read-and-deny");
    const readCall = {
      id: "stepfun-read-call",
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
    };
    const calls = [
      readCall,
      {
        id: "stepfun-edit-call",
        type: "function",
        function: {
          name: "edit",
          arguments: JSON.stringify({
            path: "allowed/notes.txt",
            expectedRevision: revision(before),
            replacement: "must remain unchanged\n",
          }),
        },
      },
    ];
    const requests: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      expect(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      ).toBe("https://api.stepfun.ai/v1/chat/completions");
      if (typeof init?.body !== "string")
        throw new Error("provider request body was not serialized");
      requests.push(withoutBase(object(JSON.parse(init.body))));
      if (requests.length === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "I will inspect the note.",
                reasoning: "Use the admitted read boundary.",
                tool_calls: calls.map((call, index) => ({ ...call, index })),
              },
              finish_reason: "tool_calls",
            },
            "stepfun-tools",
          ),
        ]);
      }
      if (requests.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The note was read; the edit was denied." },
              finish_reason: "stop",
            },
            "stepfun-text",
          ),
        ]);
      }
      throw new Error("private StepFun provider request was unexpectedly replayed");
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "stepfun",
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    if (turn.status !== "completed") throw new Error("StepFun file turn did not complete");
    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read; the edit was denied.",
    });
    expect(turn.toolResults).toMatchObject([
      {
        callId: "stepfun-read-call",
        result: { status: "completed", operation: "read", text: before },
      },
      { callId: "stepfun-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requests).toHaveLength(2);
    expect(
      requests.every((request) => !Object.hasOwn(request, "context_length_exceeded_behavior")),
    ).toBe(true);
    expect(requests.every((request) => request["stream"] === true)).toBe(true);
    const replay = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "stepfun",
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(replay).toMatchObject({ status: "completed", text: turn.text });
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(before);
    const messages = requests[1]?.["messages"];
    if (!Array.isArray(messages)) throw new Error("StepFun continuation omitted native history");
    expect(record(messages[1])).toEqual({
      role: "assistant",
      content: "I will inspect the note.",
      tool_calls: calls,
    });
    expect(record(messages[2])).toMatchObject({ role: "tool", tool_call_id: "stepfun-read-call" });
    expect(JSON.parse(record(messages[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(record(messages[3])).toMatchObject({ role: "tool", tool_call_id: "stepfun-edit-call" });
    expect(JSON.parse(record(messages[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const history = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "stepfun-chat-completions",
      accountBindingId: selection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "stepfun-chat-completions",
            accountBindingId: selection.accountId,
            opaque: { reasoning: "Use the admitted read boundary." },
          },
        },
        { kind: "tool-result", effectId: "stepfun-read-call" },
        { kind: "tool-result", effectId: "stepfun-edit-call" },
      ],
    });

    const foreignAccount = await admit(
      runtime,
      "stepfun-foreign-account",
      "session-stepfun-read-and-deny",
    );
    const beforeForeignCall = requests.length;
    const foreignAccountTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignAccount),
      selection: { ...selection, accountId: "another-stepfun-account" },
      service: "stepfun",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignAccountTurn).toMatchObject({ status: "context-unavailable" });
    expect(requests).toHaveLength(beforeForeignCall);

    const foreignProvider = await admit(
      runtime,
      "stepfun-foreign-provider",
      "session-stepfun-read-and-deny",
    );
    const foreignProviderTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignProvider),
      selection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignProviderTurn).toMatchObject({ status: "context-unavailable" });
    expect(requests).toHaveLength(beforeForeignCall);

    const reflectedAdmission = await admit(
      runtime,
      "stepfun-reflection",
      "session-stepfun-reflection",
    );
    let reflectedSends = 0;
    const reflected = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, reflectedAdmission),
      selection,
      service: "stepfun",
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        reflectedSends++;
        const split = Math.floor(selection.apiKey.length / 2);
        return stream([
          chatChunk(
            { index: 0, delta: { reasoning: selection.apiKey.slice(0, split) }, finish_reason: "" },
            "reflection",
          ),
          chatChunk(
            {
              index: 0,
              delta: { reasoning: selection.apiKey.slice(split) },
              finish_reason: "stop",
            },
            "reflection",
          ),
        ]);
      },
    });
    expect(reflected.status).not.toBe("completed");
    expect(reflectedSends).toBe(1);
    expect(reflected.responses).toHaveLength(1);
    expect(reflected.responses[0]).toMatchObject({
      status: "unknown",
      text: "",
      events: [],
      toolCalls: [],
      usage: null,
    });
    expect(JSON.stringify(reflected)).not.toContain(selection.apiKey);
    expect(readFileSync(file, "utf8")).toBe(before);

    const malformedAdmission = await admit(
      runtime,
      "stepfun-malformed-reflection",
      "session-stepfun-malformed-reflection",
    );
    let malformedSends = 0;
    const malformed = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, malformedAdmission),
      selection,
      service: "stepfun",
      journal,
      maxModelRequests: 2,
      fetcher: async () => {
        malformedSends++;
        const split = Math.floor(selection.apiKey.length / 2);
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                content: "Safe partial answer.",
                reasoning: "Safe partial reasoning.",
                tool_calls: [
                  {
                    index: 0,
                    id: "reflected-read",
                    type: "function",
                    function: {
                      name: "read",
                      arguments: '{"path":"' + selection.apiKey.slice(0, split),
                    },
                  },
                ],
              },
              finish_reason: "",
            },
            "malformed-reflection",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: {
                      arguments: selection.apiKey.slice(split),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
            "malformed-reflection",
          ),
        ]);
      },
    });
    expect(malformed).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    expect(malformed.responses).toHaveLength(1);
    expect(malformed.responses[0]).toMatchObject({
      status: "unknown",
      text: "Safe partial answer.",
      reasoningContent: "Safe partial reasoning.",
      events: [],
      toolCalls: [],
      usage: null,
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
    expect(malformed.toolResults).toEqual([]);
    expect(malformedSends).toBe(1);
    expect(JSON.stringify(malformed)).not.toContain(selection.apiKey);
    expect(readFileSync(file, "utf8")).toBe(before);

    const cancelledAdmission = await admit(
      runtime,
      "stepfun-cancelled",
      "session-stepfun-cancelled",
    );
    const controller = new AbortController();
    controller.abort();
    const cancelled = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, cancelledAdmission),
      selection,
      service: "stepfun",
      journal,
      maxModelRequests: 1,
      fetcher,
      signal: controller.signal,
    });
    expect(cancelled.status).not.toBe("completed");
    expect(requests).toHaveLength(beforeForeignCall);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
