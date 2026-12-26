import { createHash } from "node:crypto";
import { setParallelReads } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
import {
  bindCompactionHost,
  type ContextReadback,
} from "../../../../packages/runtime/src/context/compaction.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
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
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/conversation.ts";
import {
  openJournal,
  type Journal,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import type {
  CommandToolExecutor,
  CommandToolResult,
} from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { completionAsStream } from "../../../helpers/completion-stream.ts";

// Every MCP call asks for progress under a fresh token.
const anyMeta: unknown = expect.any(Object);

/** These tests pin the history between the built-in system base and the trailing request context. */
const withoutBase = <T extends Record<string, unknown>>(body: T): T => {
  const messages = withoutRequestContext(body["messages"]);
  if (!Array.isArray(messages)) return body;
  const first = messages[0] as { role?: string } | undefined;
  return { ...body, messages: first?.role === "system" ? messages.slice(1) : messages };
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

function readOnlyRuntime(
  workspaceRoot: string,
  journal: OpenJournal,
  onEditApproval: () => void,
): RuntimeFileExecutionOwner {
  return new RuntimeFileExecutionOwner({
    workspaceRoot,
    policy: {
      grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
    },
    owner: {
      requestEdit: async () => {
        onEditApproval();
        return undefined;
      },
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
    profiles: profiles(),
    journal,
  });
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as Record<string, unknown>;
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasQwenUnsupportedStrictKeyword(value: ControlValue | undefined, named = false): boolean {
  if (Array.isArray(value)) return value.some((item) => hasQwenUnsupportedStrictKeyword(item));
  if (!isObject(value)) return false;
  // Under `properties` the keys are property names (a tool may have one called "pattern"), not keywords.
  return (
    (!named && ["pattern", "minLength", "maxLength"].some((key) => Object.hasOwn(value, key))) ||
    Object.entries(value).some(([key, child]) =>
      hasQwenUnsupportedStrictKeyword(child, !named && key === "properties"),
    )
  );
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

async function admitControlMessage(
  runtime: RuntimeFileExecutionOwner,
  sequenceId: string,
  sessionId: string,
  message: ControlObject,
): Promise<
  NonNullable<Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]>
> {
  const submitted = await runtime.submit({
    scope: {
      identity: { ...identity, sessionId },
      clientId: "client-chat",
      submissionId: sequenceId,
    },
    profileId: execution.profileId,
    message,
  });
  if (submitted.status !== "admitted") {
    throw new Error("private runtime did not admit the bounded control message");
  }
  return submitted;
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

function cnCompletion(
  id: string,
  message: ControlObject,
  finishReason: "stop" | "tool_calls",
): Response {
  return new Response(
    JSON.stringify({
      id,
      object: "chat.completion",
      created: 1_800_000_000,
      model: selection.model,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

function openrouterCompletion(
  id: string,
  message: ControlObject,
  finishReason: "stop" | "tool_calls",
): Response {
  return completionAsStream({
    id,
    created: 1_800_000_303,
    model: "anthropic/claude-test",
    system_fingerprint: null,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: 8,
      completion_tokens: 5,
      total_tokens: 13,
      completion_tokens_details: { reasoning_tokens: 2 },
    },
  });
}

function stream(chunks: readonly ControlObject[]): Response {
  return new Response([...chunks.map(sse), "data: [DONE]\n\n"].join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function toolCall(index: number, id: string, name: string, args: ControlObject): ControlObject {
  return {
    index,
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function completedCommandResult(): CommandToolResult {
  return {
    status: "completed",
    operation: "command",
    exitCode: 0,
    signal: null,
    stdout: "injected command output",
    stderr: "",
    stdoutRedacted: false,
    stderrRedacted: false,
    stdoutTransformed: false,
    stderrTransformed: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    cleanup: {
      status: "complete",
      scope: "posix-process-group-only",
      groupEmpty: true,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: null,
    },
    decision: {
      mode: "always-ask",
      source: "user",
      binding: "test-binding",
      actionBinding: "test-action-binding",
      contextBinding: "test-context-binding",
      policyBinding: "test-policy-binding",
    },
  };
}

it("local streaming preserves tool authority and changed-mode history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-local-chat-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Loopback fixture note\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    const localSelection = { ...selection, apiKey: "" };
    const endpoint = "http://127.0.0.1:1234/v1/chat/completions";
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("local request body was not JSON");
      requestBodies.push(withoutBase(object(JSON.parse(init.body))));
      if (requestBodies.length === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "local-read-call",
                    type: "function",
                    function: {
                      name: "read",
                      arguments: JSON.stringify({ path: "allowed/notes.txt" }),
                    },
                  },
                  {
                    index: 1,
                    id: "local-edit-call",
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
                ],
              },
              finish_reason: "tool_calls",
            },
            "local-tool-response",
          ),
        ]);
      }
      if (requestBodies.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", content: "The note was read and the edit was denied." },
              finish_reason: "stop",
            },
            "local-final-response",
          ),
        ]);
      }
      throw new Error("local Chat Completions request was unexpectedly replayed");
    };

    const admitted = await admit(runtime, "local-functions", "session-local-functions");
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: localSelection,
      service: "local",
      local: { endpoint, capabilities: "functions", responseMode: "sse" },
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read and the edit was denied.",
      toolResults: [
        {
          callId: "local-read-call",
          result: { status: "completed", operation: "read", text: before },
        },
        { callId: "local-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(readFileSync(file, "utf8")).toBe(before);
    const firstBody = requestBodies[0];
    if (!firstBody || !Array.isArray(firstBody["tools"])) {
      throw new Error("functions capability omitted its local function schemas");
    }
    expect(firstBody["stream"]).toBe(true);
    expect(firstBody["tools"].map((tool) => object(object(tool)["function"])["name"])).toContain(
      "read",
    );
    const continuation = requestBodies[1]?.["messages"];
    if (!Array.isArray(continuation)) throw new Error("local continuation omitted history");
    expect(object(continuation[1])).toMatchObject({
      role: "assistant",
      tool_calls: [{ id: "local-read-call" }, { id: "local-edit-call" }],
    });
    expect(object(continuation[2])).toMatchObject({
      role: "tool",
      tool_call_id: "local-read-call",
    });
    const history = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: expect.stringMatching(/^local-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: localSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: expect.stringMatching(/^local-chat-completions:[a-f0-9]{64}$/u),
            accountBindingId: localSelection.accountId,
          },
        },
        { kind: "tool-result", effectId: "local-read-call" },
        { kind: "tool-result", effectId: "local-edit-call" },
      ],
    });

    const previousCount = requestBodies.length;
    for (const [sequenceId, local, model] of [
      [
        "local-target-changed",
        {
          endpoint: "http://127.0.0.1:1235/v1/chat/completions",
          capabilities: "functions",
          responseMode: "sse",
        },
        selection.model,
      ],
      [
        "local-capabilities-changed",
        { endpoint, capabilities: "none", responseMode: "sse" },
        selection.model,
      ],
      [
        "local-mode-changed",
        { endpoint, capabilities: "functions", responseMode: "json" },
        selection.model,
      ],
      [
        "local-model-changed",
        { endpoint, capabilities: "functions", responseMode: "sse" },
        "another-local-model",
      ],
    ] as const) {
      const changed = await admit(runtime, sequenceId, "session-local-functions");
      const refused = await runAdmittedChatCompletionsFileLoop({
        admitted: await startAdmitted(journal, changed),
        selection: { ...localSelection, model },
        service: "local",
        local,
        journal,
        maxModelRequests: 1,
        fetcher,
      });
      expect(refused).toMatchObject({ status: "context-unavailable", toolResults: [] });
    }
    expect(requestBodies).toHaveLength(previousCount);

    const noneAdmission = await admit(runtime, "local-none", "session-local-none");
    let noneBody: Record<string, unknown> | undefined;
    const noneTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, noneAdmission),
      selection: localSelection,
      service: "local",
      local: { endpoint, capabilities: "none", responseMode: "sse" },
      journal,
      maxModelRequests: 1,
      fetcher: async (_input, init) => {
        if (typeof init?.body !== "string") throw new Error("local none request body was not JSON");
        noneBody = withoutBase(object(JSON.parse(init.body)));
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                content: "Unexpected function call.",
                tool_calls: [
                  {
                    index: 0,
                    id: "local-unsolicited-read",
                    type: "function",
                    function: {
                      name: "read",
                      arguments: JSON.stringify({ path: "allowed/notes.txt" }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
            "local-unsolicited-tool",
          ),
        ]);
      },
    });
    expect(noneTurn).toMatchObject({
      status: "invalid-tool-batch",
      reason: "unsupported-tool",
      toolResults: [],
    });
    expect(noneBody).not.toHaveProperty("tools");
    expect(noneBody).not.toHaveProperty("tool_choice");
    expect(noneBody).toMatchObject({ stream: true });
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("Novita text-only turns refuse unsolicited effects", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-novita-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Novita must not read this without tools.\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  let commandCalls = 0;
  const requestBodies: ControlObject[] = [];
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    const admitted = await admit(runtime, "novita-unsolicited-tools", "session-novita-text");
    const calls = [
      {
        id: "novita-read-call",
        type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
      },
      {
        id: "novita-command-call",
        type: "function",
        function: {
          name: "command",
          arguments: JSON.stringify({
            executable: "/usr/bin/printf",
            argv: ["unexpected"],
            cwd: ".",
            why: "Synthetic unsolicited command.",
          }),
        },
      },
    ] satisfies ControlObject[];
    const commandExecutor: CommandToolExecutor = {
      execute: async () => {
        commandCalls++;
        return completedCommandResult();
      },
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "novita",
      novita: { maxOutputTokens: 64 },
      journal,
      maxModelRequests: 1,
      commandExecutor,
      fetcher: async (_input, init) => {
        if (typeof init?.body !== "string") throw new Error("Novita request omitted JSON body");
        requestBodies.push(withoutBase(object(JSON.parse(init.body)) as ControlObject));
        return cnCompletion(
          "novita-unsolicited-tool-output",
          { role: "assistant", content: null, tool_calls: calls },
          "tool_calls",
        );
      },
    });

    expect(turn).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      responses: [
        { status: "unknown", error: { kind: "protocol", reason: "unsupported-tool-call-output" } },
      ],
      toolResults: [],
    });
    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0]).toEqual({
      messages: [{ role: "user", content: "Read the note and check the requested commands." }],
      model: selection.model,
      stream: false,
      max_tokens: 64,
    });
    expect(commandCalls).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("SiliconFlow CN completion tools preserve authority and native pairing", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-siliconflow-cn-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "CN fixture note\n";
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
    const admitted = await admit(runtime, "cn-read-and-deny", "session-cn-read-and-deny");
    const readCall = {
      id: "cn-read-call",
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
    };
    const calls = [
      readCall,
      {
        id: "cn-edit-call",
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
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string")
        throw new Error("provider request body was not serialized");
      requests.push(withoutBase(object(JSON.parse(init.body))));
      if (requests.length === 1) {
        return cnCompletion(
          "cn-tool-response",
          { role: "assistant", content: "I will inspect the note.", tool_calls: calls },
          "tool_calls",
        );
      }
      if (requests.length === 2) {
        return cnCompletion(
          "cn-text-response",
          { role: "assistant", content: "The note was read; the edit was denied." },
          "stop",
        );
      }
      throw new Error("private CN provider request was unexpectedly replayed");
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "siliconflow-cn",
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read; the edit was denied.",
    });
    expect(turn.toolResults).toMatchObject([
      { callId: "cn-read-call", result: { status: "completed", operation: "read", text: before } },
      { callId: "cn-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ stream: false });
    expect(requests[0]).not.toHaveProperty("stream_options");
    const messages = requests[1]?.["messages"];
    if (!Array.isArray(messages)) throw new Error("CN continuation omitted native history");
    expect(object(messages[1])).toEqual({
      role: "assistant",
      content: "I will inspect the note.",
      tool_calls: calls,
    });
    expect(object(messages[2])).toMatchObject({ role: "tool", tool_call_id: "cn-read-call" });
    expect(JSON.parse(object(messages[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(messages[3])).toMatchObject({ role: "tool", tool_call_id: "cn-edit-call" });
    expect(JSON.parse(object(messages[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const history = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "siliconflow-cn-chat-completions",
      accountBindingId: selection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "siliconflow-cn-chat-completions",
            accountBindingId: selection.accountId,
          },
        },
        { kind: "tool-result", effectId: "cn-read-call" },
        { kind: "tool-result", effectId: "cn-edit-call" },
      ],
    });

    const foreignAccount = await admit(runtime, "cn-foreign-account", "session-cn-read-and-deny");
    const beforeForeignCall = requests.length;
    const foreignAccountTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignAccount),
      selection: { ...selection, accountId: "another-cn-account" },
      service: "siliconflow-cn",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignAccountTurn).toMatchObject({ status: "context-unavailable" });
    expect(requests).toHaveLength(beforeForeignCall);

    const foreignProvider = await admit(runtime, "cn-foreign-provider", "session-cn-read-and-deny");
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

    const invalidBatchAdmission = await admit(
      runtime,
      "cn-invalid-tool-batch",
      "session-cn-invalid",
    );
    const invalidBatch = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, invalidBatchAdmission),
      selection,
      service: "siliconflow-cn",
      journal,
      maxModelRequests: 1,
      fetcher: async () =>
        cnCompletion(
          "cn-invalid-tool-batch-response",
          {
            role: "assistant",
            content: null,
            tool_calls: [
              readCall,
              {
                type: "function",
                function: {
                  name: "read",
                  arguments: JSON.stringify({ path: "allowed/notes.txt" }),
                },
              },
            ],
          },
          "tool_calls",
        ),
    });
    expect(invalidBatch).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      toolResults: [],
      responses: [
        { status: "unknown", error: { kind: "protocol", reason: "malformed-tool-call" } },
      ],
    });
    expect(readFileSync(file, "utf8")).toBe(before);

    const malformedAdmission = await admit(runtime, "cn-malformed-last", "session-cn-malformed");
    const malformed = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, malformedAdmission),
      selection,
      service: "siliconflow-cn",
      journal,
      maxModelRequests: 1,
      fetcher: async () =>
        new Response('{"object":"chat.completion","choices":[', {
          headers: { "content-type": "application/json" },
        }),
    });
    expect(malformed).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      toolResults: [],
      responses: [{ status: "unknown", error: { kind: "protocol" } }],
    });
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("Venice tools preserve read-only authority and prompt-bound history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-venice-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Synthetic Venice fixture note\n";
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
    const selected = {
      accountId: "venice-account-31",
      apiKey: "synthetic-venice-key-31",
      model: "venice-model-31",
    } as const;
    const admitted = await admit(runtime, "venice-read-edit", "session-venice-read-edit");
    const calls = [
      {
        id: "venice-read-call",
        type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
      },
      {
        id: "venice-edit-call",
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
    ] satisfies ControlObject[];
    const requests: ControlObject[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
      requests.push(withoutBase(object(JSON.parse(init.body))) as ControlObject);
      if (requests.length === 1) {
        return new Response(
          JSON.stringify({
            id: "venice-tool-response",
            object: "chat.completion",
            created: 1_800_000_031,
            model: "provider-reported-model",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: "I will inspect the note.",
                  reasoning_content: null,
                  tool_calls: calls,
                },
                finish_reason: "tool_calls",
                stop_reason: null,
              },
            ],
            usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
            cost: { diem: 0, usd: 0 },
            prompt_logprobs: null,
            venice_parameters: { include_venice_system_prompt: false },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      if (requests.length === 2) {
        return new Response(
          JSON.stringify({
            id: "venice-text-response",
            object: "chat.completion",
            created: 1_800_000_032,
            model: "provider-reported-model",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "The read worked; the edit was denied." },
                finish_reason: "stop",
                stop_reason: null,
              },
            ],
            usage: { prompt_tokens: 13, completion_tokens: 8, total_tokens: 21 },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      throw new Error("Venice provider request was unexpectedly repeated");
    };
    const venice = { includeSystemPrompt: false };
    const running = runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: selected,
      service: "venice",
      venice,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    Reflect.set(venice, "includeSystemPrompt", true);
    const turn = await running;

    expect(turn).toMatchObject({
      status: "completed",
      text: "The read worked; the edit was denied.",
    });
    expect(turn.toolResults).toMatchObject([
      {
        callId: "venice-read-call",
        result: { status: "completed", operation: "read", text: before },
      },
      { callId: "venice-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requests).toHaveLength(2);
    expect(
      requests.map((body) => object(body["venice_parameters"])["include_venice_system_prompt"]),
    ).toEqual([false, false]);
    expect(requests.every((body) => body["stream"] === false)).toBe(true);
    const continuation = requests[1]?.["messages"];
    if (!Array.isArray(continuation))
      throw new Error("Venice continuation omitted message history");
    expect(object(continuation[1])).toEqual({
      role: "assistant",
      content: "I will inspect the note.",
      tool_calls: calls,
    });
    expect(object(continuation[2])).toMatchObject({
      role: "tool",
      tool_call_id: "venice-read-call",
    });
    expect(JSON.parse(object(continuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(continuation[3])).toMatchObject({
      role: "tool",
      tool_call_id: "venice-edit-call",
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const history = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: expect.stringMatching(/^venice-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: selected.accountId,
      records: [
        { kind: "user-message" },
        { kind: "assistant-message" },
        { kind: "tool-result", effectId: "venice-read-call" },
        { kind: "tool-result", effectId: "venice-edit-call" },
      ],
    });

    for (const [sequenceId, selectedForRetry, includeSystemPrompt] of [
      ["venice-changed-prompt", selected, true],
      ["venice-changed-account", { ...selected, accountId: "another-venice-account" }, false],
      ["venice-changed-model", { ...selected, model: "another-venice-model" }, false],
    ] as const) {
      const followup = await admitControlMessage(runtime, sequenceId, "session-venice-read-edit", {
        text: "Continue with the existing tool history.",
      });
      const rejected = await runAdmittedChatCompletionsFileLoop({
        admitted: await startAdmitted(journal, followup),
        selection: selectedForRetry,
        service: "venice",
        venice: { includeSystemPrompt },
        journal,
        maxModelRequests: 1,
        fetcher,
      });
      expect(rejected).toMatchObject({ status: "context-unavailable" });
      expect(requests).toHaveLength(2);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("CoreWeave tools preserve authority and project-bound history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-coreweave-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Synthetic CoreWeave fixture note\n";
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
    const admitted = await admit(runtime, "coreweave-read-edit", "session-coreweave-tools");
    const calls = [
      {
        id: "coreweave-read-call",
        type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
      },
      {
        id: "coreweave-edit-call",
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
    ] satisfies ControlObject[];
    const requests: {
      readonly url: string;
      readonly redirect: RequestInit["redirect"];
      readonly headers: Headers;
      readonly body: ControlObject;
    }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("CoreWeave body was not serialized");
      requests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        redirect: init.redirect,
        headers: new Headers(init.headers),
        body: withoutBase(object(JSON.parse(init.body))) as ControlObject,
      });
      if (requests.length === 1) {
        return cnCompletion(
          "coreweave-tool-response",
          {
            role: "assistant",
            content: "I will read the note and try the denied edit.",
            tool_calls: calls,
          },
          "tool_calls",
        );
      }
      if (requests.length === 2) {
        return cnCompletion(
          "coreweave-final-response",
          { role: "assistant", content: "Read permitted; edit denied." },
          "stop",
        );
      }
      throw new Error("CoreWeave provider request was unexpectedly repeated");
    };
    const coreweave = { team: "team-31", project: "project-31" };
    const turnPromise = runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "coreweave",
      coreweave,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    Reflect.set(coreweave, "project", "mutated-project");
    const turn = await turnPromise;

    expect(turn).toMatchObject({ status: "completed", text: "Read permitted; edit denied." });
    expect(turn.responses[0]).toMatchObject({ provider: "coreweave-chat-completions" });
    expect(turn.toolResults).toMatchObject([
      {
        callId: "coreweave-read-call",
        result: { status: "completed", operation: "read", text: before },
      },
      { callId: "coreweave-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requests).toHaveLength(2);
    expect(
      requests.map(({ url, redirect, headers }) => ({
        url,
        redirect,
        project: headers.get("openai-project"),
        accept: headers.get("accept"),
      })),
    ).toEqual(
      [1, 2].map(() => ({
        url: "https://api.inference.wandb.ai/v1/chat/completions",
        redirect: "manual",
        project: "team-31/project-31",
        accept: "application/json",
      })),
    );
    expect(requests.every(({ body }) => body["stream"] === false)).toBe(true);
    const messages = requests[1]?.body["messages"];
    if (!Array.isArray(messages)) throw new Error("CoreWeave continuation omitted messages");
    expect(object(messages[1])).toEqual({
      role: "assistant",
      content: "I will read the note and try the denied edit.",
      tool_calls: calls,
    });
    expect(object(messages[2])).toMatchObject({
      role: "tool",
      tool_call_id: "coreweave-read-call",
    });
    expect(JSON.parse(object(messages[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(messages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "coreweave-edit-call",
    });
    expect(JSON.parse(object(messages[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const history = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    if (!history) throw new Error("CoreWeave continuation omitted its request cut");
    expect(history.providerId).toMatch(/^coreweave-chat-completions:[a-f0-9]{64}$/u);
    expect(history.accountBindingId).toBe(selection.accountId);

    const changed = await admitControlMessage(
      runtime,
      "coreweave-changed-project",
      "session-coreweave-tools",
      { text: "Do not reuse history from another project." },
    );
    let reachedNetwork = false;
    const changedTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, changed),
      selection,
      service: "coreweave",
      coreweave: { team: "team-31", project: "another-project" },
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        reachedNetwork = true;
        throw new Error("changed CoreWeave project reused opaque history");
      },
    });
    expect(changedTurn).toMatchObject({ status: "context-unavailable" });
    expect(reachedNetwork).toBe(false);
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("OpenRouter tools preserve authority and settings-bound history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-openrouter-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "OpenRouter fixture note\n";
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
    const admitted = await admit(runtime, "openrouter-read-edit", "session-openrouter-tools");
    const reasoningDetails: ControlObject[] = [
      {
        type: "reasoning.encrypted",
        data: "opaque-native-data",
        id: "openrouter-encrypted-1",
        format: "anthropic-claude-v1",
        index: 0,
      },
      {
        type: "reasoning.text",
        text: "unchanged native continuation fixture",
        signature: "opaque-native-signature",
        id: "openrouter-text-1",
        format: "anthropic-claude-v1",
        index: 1,
      },
    ];
    const calls = [
      {
        id: "openrouter-read-call",
        type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
      },
      {
        id: "openrouter-edit-call",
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
    const requests: {
      readonly url: string;
      readonly redirect: RequestInit["redirect"];
      readonly body: ControlObject;
    }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("OpenRouter body was not serialized");
      requests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        redirect: init.redirect,
        body: withoutBase(object(JSON.parse(init.body))) as ControlObject,
      });
      if (requests.length === 1) {
        return openrouterCompletion(
          "openrouter-tool-response",
          {
            role: "assistant",
            content: "I will read the note and try the denied edit.",
            reasoning_details: reasoningDetails,
            tool_calls: calls,
          },
          "tool_calls",
        );
      }
      if (requests.length === 2) {
        return openrouterCompletion(
          "openrouter-final-response",
          { role: "assistant", content: "Read permitted; edit denied." },
          "stop",
        );
      }
      throw new Error("OpenRouter producer was unexpectedly replayed");
    };
    const options = {
      only: ["anthropic"],
      dataCollection: "deny" as const,
      allowFallbacks: false,
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "openrouter",
      openrouter: options,
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    expect(turn).toMatchObject({ status: "completed", text: "Read permitted; edit denied." });
    expect(turn.toolResults).toMatchObject([
      {
        callId: "openrouter-read-call",
        result: { status: "completed", operation: "read", text: before },
      },
      { callId: "openrouter-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(turn.responses[0]).toMatchObject({
      provider: "openrouter-chat-completions",
      reasoningDetails,
    });
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://openrouter.ai/api/v1/chat/completions",
      "https://openrouter.ai/api/v1/chat/completions",
    ]);
    expect(requests.map(({ redirect }) => redirect)).toEqual(["manual", "manual"]);
    expect(requests.map(({ body }) => body["provider"])).toEqual([
      { only: ["anthropic"], data_collection: "deny", allow_fallbacks: false },
      { only: ["anthropic"], data_collection: "deny", allow_fallbacks: false },
    ]);
    expect(requests[0]?.body).not.toHaveProperty("stream_options");
    expect(requests[0]?.body).not.toHaveProperty("plugins");
    const messages = requests[1]?.body["messages"];
    if (!Array.isArray(messages)) throw new Error("OpenRouter continuation omitted messages");
    expect(object(messages[1])).toMatchObject({
      role: "assistant",
      reasoning_details: reasoningDetails,
      tool_calls: calls,
    });
    expect(object(messages[2])).toMatchObject({
      role: "tool",
      tool_call_id: "openrouter-read-call",
    });
    expect(object(messages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "openrouter-edit-call",
    });
    const history = await journal.conversation.readRequestCut(
      {
        identity: { ...identity, sessionId: "session-openrouter-tools" },
        clientId: "client-chat",
        profileId: execution.profileId,
        submissionId: "openrouter-read-edit",
      },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    if (!history) throw new Error("OpenRouter continuation omitted its request cut");
    expect(history.providerId).toMatch(/^openrouter-chat-completions:[a-f0-9]{64}$/u);
    expect(history.accountBindingId).toBe(selection.accountId);
    const changed = await admitControlMessage(
      runtime,
      "openrouter-changed-route",
      "session-openrouter-tools",
      { text: "Do not reuse reasoning from a changed route." },
    );
    let reachedNetwork = false;
    const changedTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, changed),
      selection,
      service: "openrouter",
      openrouter: { ...options, only: ["google"] },
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        reachedNetwork = true;
        throw new Error("changed OpenRouter routing reused opaque history");
      },
    });
    expect(changedTurn).toMatchObject({ status: "context-unavailable" });
    expect(reachedNetwork).toBe(false);
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("chat completions keeps admitted file and command history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chat-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "before\n";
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
    const activeJournal = journal;
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
      },
      owner,
      profiles: profiles(),
      journal,
    });
    const admitted = await admit(runtime, "chat-valid", "session-chat-valid");
    const controller = new AbortController();
    const commandInputs: Parameters<CommandToolExecutor["execute"]>[0][] = [];
    const commandExecutor: CommandToolExecutor = {
      execute: async (input) => {
        commandInputs.push(input);
        if (input.call.executable === "/usr/bin/denied") {
          return { status: "denied", reason: "policy" };
        }
        try {
          const intent = await activeJournal.recordIntent(
            admitted.admission.scope,
            input.call.callId,
            {
              kind: "command",
              executable: input.call.executable,
              argv: [...input.call.argv],
              cwd: input.call.cwd,
              why: input.call.why,
            },
          );
          if (!intent.created) {
            return { status: "reconcile", operation: "command", reason: "outcome-unknown" };
          }
          const receipt = await activeJournal.recordResult(
            admitted.admission.scope,
            input.call.callId,
            "completed",
          );
          return receipt.created
            ? completedCommandResult()
            : { status: "reconcile", operation: "command", reason: "result-unavailable" };
        } catch {
          return { status: "reconcile", operation: "command", reason: "result-unavailable" };
        }
      },
    };
    const calls = [
      toolCall(0, "call-read", "read", { path: "allowed/notes.txt" }),
      toolCall(1, "call-command-ok", "command", {
        executable: "/usr/bin/allowed",
        argv: ["check"],
        cwd: ".",
        why: "Run the specifically granted check.",
      }),
      toolCall(2, "call-command-denied", "command", {
        executable: "/usr/bin/denied",
        argv: ["check"],
        cwd: ".",
        why: "This command is denied by the injected executor.",
      }),
      toolCall(3, "call-edit-denied", "edit", {
        path: "allowed/notes.txt",
        expectedRevision: revision(before),
        replacement: "must remain unchanged\n",
      }),
    ];
    const requestBodies: Record<string, unknown>[] = [];
    let requestCount = 0;
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body was missing");
      requestBodies.push(withoutBase(object(JSON.parse(init.body))));
      requestCount++;
      if (requestCount === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", tool_calls: calls },
              finish_reason: "tool_calls",
            },
            "chatcmpl-tools",
          ),
        ]);
      }
      if (requestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", content: "The note was checked." },
              finish_reason: "stop",
            },
            "chatcmpl-final",
          ),
        ]);
      }
      throw new Error("chat completion request was unexpectedly repeated");
    };
    const turnInput = {
      admitted: await startAdmitted(journal, admitted),
      selection,
      journal,
      maxModelRequests: 2,
      commandExecutor,
      signal: controller.signal,
      fetcher,
    };
    const turn = await runAdmittedChatCompletionsFileLoop(turnInput);

    expect(turn).toMatchObject({ status: "completed", text: "The note was checked." });
    expect(requestCount).toBe(2);
    expect(requestBodies.map((body) => body["model"])).toEqual([selection.model, selection.model]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(commandInputs.map(({ call }) => call.callId)).toEqual([
      "call-command-ok",
      "call-command-denied",
    ]);
    expect(commandInputs[0]).toMatchObject({
      call: {
        kind: "command",
        executable: "/usr/bin/allowed",
        argv: ["check"],
        cwd: ".",
      },
      requestId: "__sypi_chat_completions_file_loop_round_1__",
      signal: controller.signal,
    });
    expect(turn.toolResults).toMatchObject([
      { callId: "call-read", result: { status: "completed", operation: "read", text: before } },
      { callId: "call-command-ok", result: { status: "completed", operation: "command" } },
      { callId: "call-command-denied", result: { status: "denied", reason: "policy" } },
      { callId: "call-edit-denied", result: { status: "denied", reason: "policy" } },
    ]);

    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    expect(continuation).toHaveLength(6);
    expect(object(continuation?.[1])).toEqual({
      role: "assistant",
      content: null,
      tool_calls: calls.map((call) => ({
        id: call["id"],
        type: "function",
        function: call["function"],
      })),
    });
    expect(object(continuation?.[2])).toMatchObject({ role: "tool", tool_call_id: "call-read" });
    expect(JSON.parse(object(continuation?.[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(JSON.parse(object(continuation?.[3])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "command",
      stdout: "injected command output",
    });
    expect(JSON.parse(object(continuation?.[4])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    expect(JSON.parse(object(continuation?.[5])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    const history = await journal.conversation.readRequestCut(
      scope,
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "openai-chat-completions",
      accountBindingId: selection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "openai-chat-completions",
            accountBindingId: selection.accountId,
          },
        },
        { kind: "tool-result", effectId: "call-read" },
        { kind: "tool-result", effectId: "call-command-ok" },
        { kind: "tool-result", effectId: "call-command-denied" },
        { kind: "tool-result", effectId: "call-edit-denied" },
      ],
    });

    const partialAdmission = await admit(runtime, "chat-partial", "session-chat-partial");
    let partialRequests = 0;
    const partialInput = {
      admitted: await startAdmitted(journal, partialAdmission),
      selection,
      journal,
      maxModelRequests: 2,
      commandExecutor,
      fetcher: async () => {
        partialRequests++;
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "partial-command",
                    type: "function",
                    function: {
                      name: "command",
                      arguments: '{"executable":"/usr/bin/allowed",',
                    },
                  },
                ],
              },
              finish_reason: null,
            },
            "chatcmpl-partial",
          ),
        ]);
      },
    };
    const partialPromise = runAdmittedChatCompletionsFileLoop(partialInput);
    const partialTurn = await partialPromise;
    expect(partialTurn).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
    });
    expect(partialTurn.toolResults).toEqual([]);
    expect(commandInputs).toHaveLength(2);
    expect(runAdmittedChatCompletionsFileLoop(partialInput)).toBe(partialPromise);
    expect(partialRequests).toBe(1);

    const oversizedAdmission = await admit(runtime, "chat-oversized", "session-chat-oversized");
    const oversizedEdit = toolCall(0, "oversized-edit", "edit", {
      path: "allowed/notes.txt",
      expectedRevision: revision(before),
      replacement: "x".repeat(65_537),
    });
    const oversized = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, oversizedAdmission),
      selection,
      journal,
      maxModelRequests: 2,
      commandExecutor,
      fetcher: async () =>
        stream([
          chatChunk(
            { index: 0, delta: { tool_calls: [oversizedEdit] }, finish_reason: "tool_calls" },
            "chatcmpl-oversized",
          ),
        ]),
    });
    expect(oversized).toMatchObject({ status: "invalid-tool-batch", reason: "duplicate-call" });
    // Answered once as not run; the same call id sent again ends the turn.
    expect(oversized.toolResults).toMatchObject([
      { callId: "oversized-edit", result: { status: "denied", reason: "policy" } },
    ]);
    expect(commandInputs).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(before);

    const mediaMessage = {
      text: "Use the attached image.",
      attachments: [{ type: "image", mediaType: "image/png", data: "AQID" }],
    } satisfies ControlObject;
    const mediaAdmission = await admitControlMessage(
      runtime,
      "chat-media-input",
      "session-chat-media-input",
      mediaMessage,
    );
    let refusedRequests = 0;
    const refusedFetcher: typeof fetch = async () => {
      refusedRequests++;
      throw new Error("unsupported media history must not reach the provider");
    };
    const mediaTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, mediaAdmission),
      selection,
      journal,
      maxModelRequests: 1,
      fetcher: refusedFetcher,
    });
    expect(mediaTurn).toMatchObject({ status: "context-unavailable" });
    expect(refusedRequests).toBe(0);

    const textAfterMediaAdmission = await admitControlMessage(
      runtime,
      "chat-text-after-media",
      "session-chat-media-input",
      { text: "Continue with a text-only request." },
    );
    const textAfterMedia = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, textAfterMediaAdmission),
      selection,
      journal,
      maxModelRequests: 1,
      fetcher: refusedFetcher,
    });
    expect(textAfterMedia).toMatchObject({ status: "context-unavailable" });
    expect(refusedRequests).toBe(0);
    const mediaHistory = await journal.conversation.readRequestCut(
      {
        ...textAfterMediaAdmission.admission.scope,
        profileId: textAfterMediaAdmission.admission.profileId,
      },
      "__sypi_chat_completions_file_loop_round_1__",
    );
    expect(
      mediaHistory?.records.map(({ submissionId, content }) => ({ submissionId, content })),
    ).toEqual([
      { submissionId: "chat-media-input", content: mediaMessage },
      {
        submissionId: "chat-text-after-media",
        content: { text: "Continue with a text-only request." },
      },
    ]);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("deepseek tool turns retain provider thinking provenance", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-deepseek-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "DeepSeek history stays account scoped.\n";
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
      policy: {
        grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
      },
      owner,
      profiles: profiles(),
      journal,
    });
    const admitted = await admit(runtime, "deepseek-tools", "session-deepseek-history");
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("request body was not serialized");
      requestBodies.push(withoutBase(object(JSON.parse(init.body))));
      if (requestBodies.length === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                reasoning_content: "Read the file, then ",
                content: "I will check permissions.",
                tool_calls: [
                  toolCall(0, "ds-read-1", "read", { path: "allowed/notes.txt" }),
                  toolCall(1, "ds-edit-1", "edit", {
                    path: "allowed/notes.txt",
                    expectedRevision: revision(before),
                    replacement: "must remain unchanged\n",
                  }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "deepseek-tool-round",
          ),
        ]);
      }
      if (requestBodies.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning_content: "The read succeeded; the edit was denied.",
                content: "The note is unchanged.",
              },
              finish_reason: "stop",
            },
            "deepseek-tool-final",
          ),
        ]);
      }
      if (requestBodies.length === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning_content: "This later answer has no tool call.",
                content: "Later answer.",
              },
              finish_reason: "stop",
            },
            "deepseek-later-final",
          ),
        ]);
      }
      throw new Error("provider request was unexpectedly repeated");
    };
    const deepseek = {
      service: "deepseek" as const,
      thinking: { enabled: true, effort: "high" as const },
    };

    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(turn).toMatchObject({ status: "completed", text: "The note is unchanged." });
    expect(turn.toolResults).toMatchObject([
      { callId: "ds-read-1", result: { status: "completed", operation: "read", text: before } },
      { callId: "ds-edit-1", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    if (!continuation) throw new Error("DeepSeek continuation omitted its message history");
    const firstAssistant = continuation.find(
      (message) => isObject(message) && message["role"] === "assistant",
    );
    expect(firstAssistant).toMatchObject({
      role: "assistant",
      content: "I will check permissions.",
      reasoning_content: "Read the file, then ",
      tool_calls: [
        { id: "ds-read-1", type: "function", function: { name: "read" } },
        { id: "ds-edit-1", type: "function", function: { name: "edit" } },
      ],
    });
    const toolMessages = continuation.filter(
      (message) => isObject(message) && message["role"] === "tool",
    );
    expect(toolMessages).toHaveLength(2);
    expect(JSON.parse(object(toolMessages[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(JSON.parse(object(toolMessages[1])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    expect(requestBodies[1]).toMatchObject({
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });

    const later = await admit(runtime, "deepseek-later", "session-deepseek-history");
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, later),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({ status: "completed", text: "Later answer." });
    const laterMessages = requestBodies[2]?.["messages"] as readonly ControlValue[] | undefined;
    expect(
      laterMessages?.filter((message) => isObject(message) && message["role"] === "assistant"),
    ).toMatchObject([
      { reasoning_content: "Read the file, then " },
      { reasoning_content: "The read succeeded; the edit was denied." },
    ]);

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    const history = await journal.conversation.readRequestCut(
      scope,
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "deepseek-chat-completions",
      accountBindingId: selection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "deepseek-chat-completions",
            accountBindingId: selection.accountId,
            opaque: { reasoning_content: "Read the file, then " },
          },
        },
        { kind: "tool-result", effectId: "ds-read-1" },
        { kind: "tool-result", effectId: "ds-edit-1" },
      ],
    });

    const retainedReasoning = "Small reasoning remains available.";
    const retainedText = "Small visible answer.";
    // A trailing dot keeps the loop guard from scanning the whole filler on every chunk.
    const oversizedReasoning = `${"r".repeat(900 * 1024 - 1)}.`;
    const oversizedText = `${"v".repeat(100 * 1024 - 1)}.`;
    const capacityRequests: Record<string, unknown>[] = [];
    const commandCallIds: string[] = [];
    let capacityRequestCount = 0;
    const capacityCommandExecutor: CommandToolExecutor = {
      execute: async ({ call }) => {
        commandCallIds.push(call.callId);
        return { status: "denied", reason: "policy" };
      },
    };
    const capacityFetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("request body was not serialized");
      capacityRequests.push(withoutBase(object(JSON.parse(init.body))));
      capacityRequestCount++;
      if (capacityRequestCount === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                reasoning_content: retainedReasoning,
                content: retainedText,
              },
              finish_reason: "stop",
            },
            "deepseek-capacity-control",
          ),
        ]);
      }
      if (capacityRequestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", reasoning_content: oversizedReasoning },
              finish_reason: null,
            },
            "deepseek-capacity-oversized",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                content: oversizedText,
                tool_calls: [
                  toolCall(0, "ds-capacity-command", "command", {
                    executable: "/usr/bin/true",
                    argv: [],
                    cwd: ".",
                    why: "Do not run when assistant history cannot be retained.",
                  }),
                ],
              },
              finish_reason: null,
            },
            "deepseek-capacity-oversized",
          ),
          chatChunk(
            { index: 0, delta: {}, finish_reason: "tool_calls" },
            "deepseek-capacity-oversized",
          ),
        ]);
      }
      if (capacityRequestCount === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { reasoning_content: "Follow-up reasoning.", content: "Follow-up answer." },
              finish_reason: "stop",
            },
            "deepseek-capacity-follow-up",
          ),
        ]);
      }
      throw new Error("capacity fixture provider request was unexpectedly repeated");
    };

    const capacityControlAdmission = await admit(
      runtime,
      "deepseek-capacity-control",
      "session-deepseek-capacity",
    );
    const capacityControl = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, capacityControlAdmission),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher: capacityFetcher,
      commandExecutor: capacityCommandExecutor,
    });
    expect(capacityControl).toMatchObject({ status: "completed", text: retainedText });

    const oversizedAdmission = await admit(
      runtime,
      "deepseek-capacity-oversized",
      "session-deepseek-capacity",
    );
    const oversizedTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, oversizedAdmission),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher: capacityFetcher,
      commandExecutor: capacityCommandExecutor,
    });
    expect(oversizedTurn).toMatchObject({
      status: "provider-failed",
      toolResults: [],
      responses: [
        {
          status: "incomplete",
          error: {
            kind: "provider-incomplete",
            reason: "assistant-record-capacity-exceeded",
          },
        },
      ],
    });
    expect(commandCallIds).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);
    const capacityReceipt = await journal.readSubmission(oversizedAdmission.admission.scope);
    expect(capacityReceipt?.effects).toMatchObject([
      { effectId: "__sypi_chat_completions_file_loop_round_1__", outcome: "failed" },
    ]);
    await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, oversizedAdmission),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher: capacityFetcher,
      commandExecutor: capacityCommandExecutor,
    });
    expect(capacityRequestCount).toBe(2);
    expect(commandCallIds).toEqual([]);

    const afterCapacityAdmission = await admit(
      runtime,
      "deepseek-after-capacity",
      "session-deepseek-capacity",
    );
    const afterCapacity = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, afterCapacityAdmission),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher: capacityFetcher,
      commandExecutor: capacityCommandExecutor,
    });
    expect(afterCapacity).toMatchObject({ status: "completed", text: "Follow-up answer." });
    const afterCapacityMessages = capacityRequests[2]?.["messages"] as
      | readonly ControlValue[]
      | undefined;
    if (!afterCapacityMessages) throw new Error("follow-up request omitted history");
    const retainedAssistantHistory = afterCapacityMessages.filter(
      (entry) => isObject(entry) && entry["role"] === "assistant",
    );
    expect(retainedAssistantHistory).toMatchObject([
      { content: retainedText, reasoning_content: retainedReasoning },
    ]);
    expect(JSON.stringify(retainedAssistantHistory)).not.toContain(oversizedReasoning);
    expect(JSON.stringify(retainedAssistantHistory)).not.toContain(oversizedText);
    expect(capacityRequestCount).toBe(3);
    expect(commandCallIds).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);

    const changedService = await admit(
      runtime,
      "deepseek-cross-service",
      "session-deepseek-history",
    );
    let crossServiceRequests = 0;
    const crossService = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, changedService),
      selection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossServiceRequests++;
        return stream([]);
      },
    });
    expect(crossService).toMatchObject({ status: "context-unavailable" });
    expect(crossServiceRequests).toBe(0);

    const changedAccount = await admit(
      runtime,
      "deepseek-cross-account",
      "session-deepseek-history",
    );
    let crossAccountRequests = 0;
    const crossAccount = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, changedAccount),
      selection: { ...selection, accountId: "another-account" },
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossAccountRequests++;
        return stream([]);
      },
    });
    expect(crossAccount).toMatchObject({ status: "context-unavailable" });
    expect(crossAccountRequests).toBe(0);

    const missingReasonAdmission = await admit(
      runtime,
      "deepseek-missing-reasoning",
      "session-deepseek-missing-reasoning",
    );
    let missingReasonRequests = 0;
    const missingReason = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, missingReasonAdmission),
      selection,
      ...deepseek,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        missingReasonRequests++;
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  toolCall(0, "ds-missing-reason-read", "read", { path: "allowed/notes.txt" }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "deepseek-missing-reasoning",
          ),
        ]);
      },
    });
    expect(missingReason).toMatchObject({ status: "provider-failed", toolResults: [] });
    expect(missingReasonRequests).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("cerebras tool turns retain provider reasoning provenance", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cerebras-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Cerebras history stays account scoped.\n";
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
    const admitted = await admit(runtime, "cerebras-tools", "session-cerebras-history");
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("request body was not serialized");
      requestBodies.push(withoutBase(object(JSON.parse(init.body))));
      if (requestBodies.length === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                reasoning: "Read the file, then ",
                content: "I will inspect it.",
                tool_calls: [toolCall(0, "cb-read-1", "read", { path: "allowed/notes.txt" })],
              },
              finish_reason: "tool_calls",
            },
            "cerebras-tool-round",
          ),
        ]);
      }
      if (requestBodies.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning: "The read succeeded.",
                content: "The note is unchanged.",
              },
              finish_reason: "stop",
            },
            "cerebras-tool-final",
          ),
        ]);
      }
      if (requestBodies.length === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { reasoning: "The prior answer remains available.", content: "Later answer." },
              finish_reason: "stop",
            },
            "cerebras-later-final",
          ),
        ]);
      }
      throw new Error("provider request was unexpectedly repeated");
    };
    const cerebras = {
      service: "cerebras" as const,
      cerebras: { reasoningEffort: "low" as const, clearThinking: true },
    };
    const cerebrasSelection = { ...selection, model: "qwen-3.8-27b" };

    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: cerebrasSelection,
      ...cerebras,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(turn).toMatchObject({ status: "completed", text: "The note is unchanged." });
    expect(turn.toolResults).toMatchObject([
      { callId: "cb-read-1", result: { status: "completed", operation: "read", text: before } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    const serializedTools = requestBodies[0]?.["tools"];
    if (!Array.isArray(serializedTools) || serializedTools.length === 0) {
      throw new Error("Cerebras request omitted its production tool schemas");
    }
    // test-lint-allow vacuous-universal: serializedTools is non-empty: the guard above throws otherwise.
    for (const rawTool of serializedTools) {
      if (!isObject(rawTool) || !isObject(rawTool["function"])) {
        throw new Error("Cerebras request contained a malformed production tool");
      }
      const fn = rawTool["function"];
      const parameters = fn["parameters"];
      if (!isObject(parameters)) throw new Error("Cerebras tool omitted its parameters");
      expect(fn["strict"]).toBe(true);
      expect(hasQwenUnsupportedStrictKeyword(parameters)).toBe(false);
    }
    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    if (!continuation) throw new Error("Cerebras continuation omitted its message history");
    const firstAssistant = continuation.find(
      (message) => isObject(message) && message["role"] === "assistant",
    );
    expect(firstAssistant).toMatchObject({
      role: "assistant",
      content: "I will inspect it.",
      reasoning: "Read the file, then ",
      tool_calls: [{ id: "cb-read-1", type: "function", function: { name: "read" } }],
    });
    expect(requestBodies[1]).toMatchObject({ reasoning_format: "parsed", clear_thinking: true });
    expect(requestBodies[1]).not.toHaveProperty("stream_options");
    const toolMessages = continuation.filter(
      (message) => isObject(message) && message["role"] === "tool",
    );
    expect(toolMessages).toHaveLength(1);
    expect(JSON.parse(object(toolMessages[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    const history = await journal.conversation.readRequestCut(
      scope,
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "cerebras-chat-completions",
      accountBindingId: cerebrasSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "cerebras-chat-completions",
            accountBindingId: cerebrasSelection.accountId,
            opaque: { reasoning: "Read the file, then " },
          },
        },
        { kind: "tool-result", effectId: "cb-read-1" },
      ],
    });

    const later = await admit(runtime, "cerebras-later", "session-cerebras-history");
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, later),
      selection: cerebrasSelection,
      ...cerebras,
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({ status: "completed", text: "Later answer." });
    const laterMessages = requestBodies[2]?.["messages"] as readonly ControlValue[] | undefined;
    expect(
      laterMessages?.filter((message) => isObject(message) && message["role"] === "assistant"),
    ).toMatchObject([{ reasoning: "Read the file, then " }, { reasoning: "The read succeeded." }]);

    const crossService = await admit(runtime, "cerebras-cross-service", "session-cerebras-history");
    let crossServiceRequests = 0;
    const changedService = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, crossService),
      selection: cerebrasSelection,
      service: "deepseek",
      thinking: { enabled: true, effort: "high" },
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossServiceRequests++;
        return stream([]);
      },
    });
    expect(changedService).toMatchObject({ status: "context-unavailable" });
    expect(crossServiceRequests).toBe(0);

    const crossAccount = await admit(runtime, "cerebras-cross-account", "session-cerebras-history");
    let crossAccountRequests = 0;
    const changedAccount = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, crossAccount),
      selection: { ...cerebrasSelection, accountId: "another-account" },
      ...cerebras,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossAccountRequests++;
        return stream([]);
      },
    });
    expect(changedAccount).toMatchObject({ status: "context-unavailable" });
    expect(crossAccountRequests).toBe(0);
    expect(requestBodies).toHaveLength(3);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("groq tool turns retain model and reasoning provenance", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-groq-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Groq history stays account scoped.\n";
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
    const groqSelection = { ...selection, model: "openai/gpt-oss-20b" };
    const groq = {
      service: "groq" as const,
      groq: { reasoningEffort: "high" as const, includeReasoning: true },
    };
    const nullReasoningAdmission = await admit(
      runtime,
      "groq-null-reasoning",
      "session-groq-history",
    );
    const nullReasoningTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, nullReasoningAdmission),
      selection: groqSelection,
      ...groq,
      journal,
      maxModelRequests: 1,
      fetcher: async () =>
        stream([
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", reasoning: null, content: "Earlier answer." },
              finish_reason: "stop",
            },
            "groq-null-reasoning",
          ),
        ]),
    });
    expect(nullReasoningTurn).toMatchObject({ status: "completed", text: "Earlier answer." });
    expect(nullReasoningTurn.responses[0]?.reasoningContent).toBeNull();

    const admitted = await admit(runtime, "groq-tools", "session-groq-history");
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("request body was not serialized");
      requestBodies.push(withoutBase(object(JSON.parse(init.body))));
      if (requestBodies.length === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                reasoning: "Read the file, then ",
                content: "I will inspect it.",
                tool_calls: [
                  toolCall(0, "groq-read-1", "read", { path: "allowed/notes.txt" }),
                  toolCall(1, "groq-edit-1", "edit", {
                    path: "allowed/notes.txt",
                    expectedRevision: revision(before),
                    replacement: "must remain unchanged\n",
                  }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "groq-tool-round",
          ),
        ]);
      }
      if (requestBodies.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning: "The read succeeded and the edit was refused.",
                content: "The note is unchanged.",
              },
              finish_reason: "stop",
            },
            "groq-tool-final",
          ),
        ]);
      }
      if (requestBodies.length === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning: "Earlier reasoning remains provider-bound.",
                content: "Later answer.",
              },
              finish_reason: "stop",
            },
            "groq-later-final",
          ),
        ]);
      }
      throw new Error("Groq provider request was unexpectedly repeated");
    };

    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: groqSelection,
      ...groq,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(turn).toMatchObject({ status: "completed", text: "The note is unchanged." });
    expect(turn.toolResults).toMatchObject([
      { callId: "groq-read-1", result: { status: "completed", operation: "read", text: before } },
      { callId: "groq-edit-1", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requestBodies[0]).toMatchObject({
      model: "openai/gpt-oss-20b",
      reasoning_effort: "high",
      include_reasoning: true,
    });
    expect(requestBodies[0]).not.toHaveProperty("reasoning_format");
    expect(requestBodies[0]).not.toHaveProperty("stream_options");
    const tools = requestBodies[0]?.["tools"];
    if (!Array.isArray(tools) || tools.length === 0) {
      throw new Error("Groq request omitted its production tool schemas");
    }
    const toolNames: string[] = [];
    let editRevisionSchema: ControlObject | undefined;
    // test-lint-allow vacuous-universal: tools is non-empty: the guard above throws otherwise.
    for (const rawTool of tools) {
      if (!isObject(rawTool) || !isObject(rawTool["function"])) {
        throw new Error("Groq request contained a malformed production tool");
      }
      const fn = rawTool["function"];
      const name = fn["name"];
      if (typeof name !== "string") throw new Error("Groq tool omitted its function name");
      toolNames.push(name);
      expect(fn).not.toHaveProperty("strict");
      if (name === "edit") {
        const parameters = fn["parameters"];
        if (!isObject(parameters)) throw new Error("edit schema omitted its object parameters");
        const properties = parameters["properties"];
        if (!isObject(properties) || !isObject(properties["expectedRevision"])) {
          throw new Error("Groq edit schema omitted its revision constraint");
        }
        editRevisionSchema = properties["expectedRevision"];
      }
    }
    expect(toolNames).toContain("read");
    expect(toolNames).toContain("edit");
    expect(toolNames).not.toContain("command");
    if (!editRevisionSchema) throw new Error("Groq edit schema omitted its revision constraint");
    expect(editRevisionSchema).toHaveProperty("pattern");

    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    if (!continuation) throw new Error("Groq continuation omitted its message history");
    const assistantMessages = continuation.filter(
      (message) => isObject(message) && message["role"] === "assistant",
    );
    expect(assistantMessages).toMatchObject([
      { role: "assistant", content: "Earlier answer.", reasoning: null },
      {
        role: "assistant",
        content: "I will inspect it.",
        reasoning: "Read the file, then ",
        tool_calls: [
          { id: "groq-read-1", type: "function", function: { name: "read" } },
          { id: "groq-edit-1", type: "function", function: { name: "edit" } },
        ],
      },
    ]);
    expect(requestBodies[1]).toMatchObject({
      model: "openai/gpt-oss-20b",
      include_reasoning: true,
      reasoning_effort: "high",
    });
    const toolMessages = continuation.filter(
      (message) => isObject(message) && message["role"] === "tool",
    );
    expect(toolMessages).toHaveLength(2);
    expect(JSON.parse(object(toolMessages[0])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(JSON.parse(object(toolMessages[1])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    const history = await journal.conversation.readRequestCut(
      scope,
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "groq-chat-completions",
      accountBindingId: groqSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "groq-chat-completions",
            accountBindingId: groqSelection.accountId,
            opaque: { role: "assistant", content: "Earlier answer.", reasoning: null },
          },
        },
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "groq-chat-completions",
            accountBindingId: groqSelection.accountId,
            opaque: { reasoning: "Read the file, then " },
          },
        },
        { kind: "tool-result", effectId: "groq-read-1" },
        { kind: "tool-result", effectId: "groq-edit-1" },
      ],
    });

    const later = await admit(runtime, "groq-later", "session-groq-history");
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, later),
      selection: groqSelection,
      ...groq,
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({ status: "completed", text: "Later answer." });
    const laterMessages = requestBodies[2]?.["messages"] as readonly ControlValue[] | undefined;
    expect(
      laterMessages?.filter((message) => isObject(message) && message["role"] === "assistant"),
    ).toMatchObject([
      { reasoning: null },
      { reasoning: "Read the file, then " },
      { reasoning: "The read succeeded and the edit was refused." },
    ]);

    const crossServiceAdmission = await admit(
      runtime,
      "groq-cross-service",
      "session-groq-history",
    );
    let crossServiceRequests = 0;
    const crossService = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, crossServiceAdmission),
      selection: groqSelection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossServiceRequests++;
        return stream([]);
      },
    });
    expect(crossService).toMatchObject({ status: "context-unavailable" });
    expect(crossServiceRequests).toBe(0);

    const crossAccountAdmission = await admit(
      runtime,
      "groq-cross-account",
      "session-groq-history",
    );
    let crossAccountRequests = 0;
    const crossAccount = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, crossAccountAdmission),
      selection: { ...groqSelection, accountId: "another-account" },
      ...groq,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossAccountRequests++;
        return stream([]);
      },
    });
    expect(crossAccount).toMatchObject({ status: "context-unavailable" });
    expect(crossAccountRequests).toBe(0);

    const stoppedAdmission = await admit(
      runtime,
      "groq-stream-stopped",
      "session-groq-stream-stopped",
    );
    let stoppedRequests = 0;
    const stoppedFetcher: typeof fetch = async () => {
      stoppedRequests++;
      return stream([
        chatChunk(
          {
            index: 0,
            delta: {
              tool_calls: [toolCall(0, "groq-stopped-read", "read", { path: "allowed/notes.txt" })],
            },
            finish_reason: "tool_calls",
          },
          "groq-stopped-tool",
        ),
        {
          id: "groq-stopped-tool",
          object: "chat.completion.chunk",
          created: 1_800_000_000,
          model: groqSelection.model,
          choices: [],
          x_groq: { error: "stream stopped early" },
        },
      ]);
    };
    const stopped = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, stoppedAdmission),
      selection: groqSelection,
      ...groq,
      journal,
      maxModelRequests: 1,
      fetcher: stoppedFetcher,
    });
    expect(stopped).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      responses: [
        {
          status: "unknown",
          toolCalls: [],
          error: { kind: "protocol", reason: "groq-stream-stopped-early" },
        },
      ],
      toolResults: [],
    });
    expect(readFileSync(file, "utf8")).toBe(before);
    await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, stoppedAdmission),
      selection: groqSelection,
      ...groq,
      journal,
      maxModelRequests: 1,
      fetcher: stoppedFetcher,
    });
    expect(stoppedRequests).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requestBodies).toHaveLength(3);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("fireworks tool turns retain model and reasoning provenance", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-fireworks-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Fireworks history stays account scoped.\n";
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
    const fireworksSelection = { ...selection, model: "selected-fireworks-model" };
    const fireworks = {
      service: "fireworks" as const,
      fireworks: { reasoningEffort: 4096, reasoningHistory: "interleaved" as const },
    };
    const admitted = await admit(runtime, "fireworks-tools", "session-fireworks-history");
    const requestBodies: Record<string, unknown>[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("request body was not serialized");
      requestBodies.push(withoutBase(object(JSON.parse(init.body))));
      if (requestBodies.length === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                reasoning_content: "Read the file, then ",
                content: "I will inspect it.",
                tool_calls: [
                  toolCall(0, "fireworks-read-1", "read", { path: "allowed/notes.txt" }),
                  toolCall(1, "fireworks-edit-1", "edit", {
                    path: "allowed/notes.txt",
                    expectedRevision: revision(before),
                    replacement: "must remain unchanged\n",
                  }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "fireworks-tool-round",
          ),
        ]);
      }
      if (requestBodies.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning_content: "The read succeeded and the edit was refused.",
                content: "The note is unchanged.",
              },
              finish_reason: "stop",
            },
            "fireworks-tool-final",
          ),
        ]);
      }
      if (requestBodies.length === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning_content: "Earlier reasoning remains provider-bound.",
                content: "Later answer.",
              },
              finish_reason: "stop",
            },
            "fireworks-later-final",
          ),
        ]);
      }
      throw new Error("Fireworks provider request was unexpectedly repeated");
    };

    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(turn).toMatchObject({ status: "completed", text: "The note is unchanged." });
    expect(turn.toolResults).toMatchObject([
      {
        callId: "fireworks-read-1",
        result: { status: "completed", operation: "read", text: before },
      },
      { callId: "fireworks-edit-1", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requestBodies[0]).toMatchObject({
      model: fireworksSelection.model,
      reasoning_effort: 4096,
      reasoning_history: "interleaved",
      stream_options: { include_usage: true },
    });
    const tools = requestBodies[0]?.["tools"];
    if (!Array.isArray(tools) || tools.length === 0) {
      throw new Error("Fireworks request omitted its production tool schemas");
    }
    const toolNames = tools.map((rawTool) => {
      if (!isObject(rawTool) || !isObject(rawTool["function"])) {
        throw new Error("Fireworks request contained a malformed production tool");
      }
      const name = rawTool["function"]["name"];
      if (typeof name !== "string") throw new Error("Fireworks tool omitted its name");
      return name;
    });
    expect(toolNames).toContain("read");
    expect(toolNames).toContain("edit");
    expect(toolNames).not.toContain("command");

    const continuation = requestBodies[1]?.["messages"] as readonly ControlValue[] | undefined;
    if (!continuation) throw new Error("Fireworks continuation omitted its message history");
    const assistantMessages = continuation.filter(
      (message) => isObject(message) && message["role"] === "assistant",
    );
    expect(assistantMessages).toMatchObject([
      {
        role: "assistant",
        content: "I will inspect it.",
        reasoning_content: "Read the file, then ",
        tool_calls: [
          { id: "fireworks-read-1", type: "function", function: { name: "read" } },
          { id: "fireworks-edit-1", type: "function", function: { name: "edit" } },
        ],
      },
    ]);
    expect(
      continuation.filter((message) => isObject(message) && message["role"] === "tool"),
    ).toHaveLength(2);

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    const history = await journal.conversation.readRequestCut(
      scope,
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "fireworks-chat-completions",
      accountBindingId: fireworksSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "fireworks-chat-completions",
            accountBindingId: fireworksSelection.accountId,
            opaque: {
              role: "assistant",
              content: "I will inspect it.",
              reasoning_content: "Read the file, then ",
            },
          },
        },
        { kind: "tool-result", effectId: "fireworks-read-1" },
        { kind: "tool-result", effectId: "fireworks-edit-1" },
      ],
    });

    const later = await admit(runtime, "fireworks-later", "session-fireworks-history");
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, later),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({ status: "completed", text: "Later answer." });
    const laterMessages = requestBodies[2]?.["messages"] as readonly ControlValue[] | undefined;
    expect(
      laterMessages?.filter((message) => isObject(message) && message["role"] === "assistant"),
    ).toMatchObject([
      { reasoning_content: "Read the file, then " },
      { reasoning_content: "The read succeeded and the edit was refused." },
    ]);

    const crossServiceAdmission = await admit(
      runtime,
      "fireworks-cross-service",
      "session-fireworks-history",
    );
    let crossServiceRequests = 0;
    const crossService = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, crossServiceAdmission),
      selection: fireworksSelection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossServiceRequests++;
        return stream([]);
      },
    });
    expect(crossService).toMatchObject({ status: "context-unavailable" });
    expect(crossServiceRequests).toBe(0);

    const crossAccountAdmission = await admit(
      runtime,
      "fireworks-cross-account",
      "session-fireworks-history",
    );
    let crossAccountRequests = 0;
    const crossAccount = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, crossAccountAdmission),
      selection: { ...fireworksSelection, accountId: "another-account" },
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        crossAccountRequests++;
        return stream([]);
      },
    });
    expect(crossAccount).toMatchObject({ status: "context-unavailable" });
    expect(crossAccountRequests).toBe(0);

    const unknownHistoryAdmission = await admit(
      runtime,
      "fireworks-unknown-history",
      "session-fireworks-history",
    );
    await journal.conversation.appendRecord({
      ...unknownHistoryAdmission.admission.scope,
      profileId: unknownHistoryAdmission.admission.profileId,
      recordId: "assistant:fireworks-unknown-history",
      kind: "assistant-message",
      content: { text: "Stored opaque history has an unknown field." },
      provider: {
        providerId: "fireworks-chat-completions",
        accountBindingId: fireworksSelection.accountId,
        opaque: {
          role: "assistant",
          content: "Stored opaque history has an unknown field.",
          reasoning_content: "kept separate",
          unknown: "must be refused",
        },
      },
    });
    let unknownHistoryRequests = 0;
    const unknownHistory = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, unknownHistoryAdmission),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        unknownHistoryRequests++;
        return stream([]);
      },
    });
    expect(unknownHistory).toMatchObject({ status: "context-unavailable" });
    expect(unknownHistoryRequests).toBe(0);

    const stoppedAdmission = await admit(runtime, "fireworks-stopped", "session-fireworks-stopped");
    let stoppedRequests = 0;
    const stoppedFetcher: typeof fetch = async () => {
      stoppedRequests++;
      const stoppedChunk = chatChunk(
        {
          index: 0,
          delta: { reasoning_content: "Partial reasoning without a terminal result." },
          finish_reason: null,
        },
        "fireworks-stopped-stream",
      );
      return new Response(sse(stoppedChunk), { headers: { "content-type": "text/event-stream" } });
    };
    const stopped = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, stoppedAdmission),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher: stoppedFetcher,
    });
    expect(stopped).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-outcome",
      responses: [{ status: "unknown", error: { kind: "transport", phase: "stream" } }],
      toolResults: [],
    });
    await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, stoppedAdmission),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher: stoppedFetcher,
    });
    expect(stoppedRequests).toBe(1);

    const capacityAdmission = await admit(
      runtime,
      "fireworks-capacity",
      "session-fireworks-capacity",
    );
    // A trailing dot keeps the loop guard from scanning the whole filler on every chunk.
    const largeReasoning = `${"r".repeat(524_287)}.`;
    let capacityRequests = 0;
    const capacity = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, capacityAdmission),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        capacityRequests++;
        return stream([
          chatChunk(
            { index: 0, delta: { reasoning_content: largeReasoning }, finish_reason: null },
            "fireworks-capacity-1",
          ),
          chatChunk(
            { index: 0, delta: { reasoning_content: largeReasoning }, finish_reason: null },
            "fireworks-capacity-1",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  toolCall(0, "fireworks-capacity-edit", "edit", {
                    path: "allowed/notes.txt",
                    expectedRevision: revision(before),
                    replacement: "must not be written\n",
                  }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "fireworks-capacity-1",
          ),
        ]);
      },
    });
    expect(capacity).toMatchObject({
      status: "provider-failed",
      responses: [
        {
          status: "incomplete",
          error: { kind: "provider-incomplete", reason: "assistant-record-capacity-exceeded" },
        },
      ],
      toolResults: [],
    });
    expect(capacityRequests).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
    const capacityReceipt = await journal.readSubmission(capacityAdmission.admission.scope);
    expect(capacityReceipt?.effects).toHaveLength(1);
    expect(capacityReceipt?.effects).toMatchObject([
      { effectId: "__sypi_chat_completions_file_loop_round_1__", outcome: "failed" },
    ]);
    const capacitySequence = await journal.lastSequence();
    await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, capacityAdmission),
      selection: fireworksSelection,
      ...fireworks,
      journal,
      maxModelRequests: 1,
      fetcher: async () => {
        capacityRequests++;
        return stream([]);
      },
    });
    expect(capacityRequests).toBe(1);
    expect(await journal.lastSequence()).toBe(capacitySequence);
    expect(await journal.readSubmission(capacityAdmission.admission.scope)).toEqual(
      capacityReceipt,
    );
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("deepinfra tool turns preserve admitted authority and history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-deepinfra-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "DeepInfra may read this note.\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  let editApprovals = 0;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = readOnlyRuntime(workspace, journal, () => {
      editApprovals++;
    });
    const admitted = await admit(runtime, "deepinfra-tool-turn", "session-deepinfra-tool-turn");
    const deepinfraSelection = { ...selection, model: "tencent/Hy4-preview" };
    const editArguments = JSON.stringify({
      path: "allowed/notes.txt",
      expectedRevision: revision(before),
      replacement: "the read-only grant must not allow this edit\n",
    });
    const argumentSplit = Math.floor(editArguments.length / 2);
    const requestBodies: ControlObject[] = [];
    const requestUrls: string[] = [];
    let requestCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body was missing");
      requestCount++;
      const parsedBody = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
      if (!isObject(parsedBody)) throw new Error("provider request body was not an object");
      requestBodies.push(withoutBase(parsedBody));
      requestUrls.push(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (requestCount === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "deepinfra-read-call",
                    type: "function",
                    function: { name: "re", arguments: '{"path":"allowed/' },
                  },
                  {
                    index: 1,
                    id: "deepinfra-edit-call",
                    type: "function",
                    function: {
                      name: "ed",
                      arguments: editArguments.slice(0, argumentSplit),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
            "deepinfra-tools-1",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 1,
                    id: null,
                    type: null,
                    function: {
                      name: null,
                      arguments: editArguments.slice(argumentSplit, argumentSplit + 12),
                    },
                  },
                  {
                    index: 0,
                    id: null,
                    type: null,
                    function: { name: null, arguments: "notes." },
                  },
                ],
              },
              finish_reason: null,
            },
            "deepinfra-tools-1",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 1,
                    function: {
                      name: "it",
                      arguments: editArguments.slice(argumentSplit + 12),
                    },
                  },
                  { index: 0, function: { name: "ad", arguments: 'txt"}' } },
                ],
              },
              finish_reason: null,
            },
            "deepinfra-tools-1",
          ),
          chatChunk({ index: 0, delta: {}, finish_reason: "tool_calls" }, "deepinfra-tools-1"),
        ]);
      }
      if (requestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The note was read; the ungranted edit was refused." },
              finish_reason: "stop",
            },
            "deepinfra-tools-2",
          ),
        ]);
      }
      if (requestCount === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The saved read and denial remain in this history." },
              finish_reason: "stop",
            },
            "deepinfra-followup-1",
          ),
        ]);
      }
      if (requestCount === 4) {
        // A trailing dot keeps the loop guard from scanning the whole filler on every chunk.
        const largeContent = `${"r".repeat(524_287)}.`;
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: largeContent },
              finish_reason: null,
            },
            "deepinfra-capacity-1",
          ),
          chatChunk(
            {
              index: 0,
              delta: { content: largeContent },
              finish_reason: null,
            },
            "deepinfra-capacity-1",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  toolCall(0, "deepinfra-capacity-edit", "edit", {
                    path: "allowed/notes.txt",
                    expectedRevision: revision(before),
                    replacement: "full-record capacity must refuse this edit\n",
                  }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "deepinfra-capacity-1",
          ),
        ]);
      }
      throw new Error("DeepInfra tool turn issued an unexpected provider request");
    };
    const toolDescriptions = {
      read: "Read the granted workspace file.",
      edit: "Attempt an edit through the existing permission gate.",
    };
    const turnInput = {
      admitted: await startAdmitted(journal, admitted),
      selection: deepinfraSelection,
      service: "deepinfra" as const,
      journal,
      maxModelRequests: 2,
      toolDescriptions,
      fetcher,
    };
    const firstPromise = runAdmittedChatCompletionsFileLoop(turnInput);
    const turn = await firstPromise;

    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read; the ungranted edit was refused.",
      toolResults: [
        {
          callId: "deepinfra-read-call",
          result: { status: "completed", operation: "read", text: before },
        },
        { callId: "deepinfra-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(runAdmittedChatCompletionsFileLoop(turnInput)).toBe(firstPromise);
    expect(requestCount).toBe(2);
    expect(requestUrls).toEqual([
      "https://api.deepinfra.com/v1/openai/chat/completions",
      "https://api.deepinfra.com/v1/openai/chat/completions",
    ]);
    expect(requestBodies.map((body) => body["model"])).toEqual([
      deepinfraSelection.model,
      deepinfraSelection.model,
    ]);
    expect(requestBodies.map((body) => body["stream_options"])).toEqual([undefined, undefined]);
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);

    const firstContinuation = requestBodies[1]?.["messages"];
    if (!Array.isArray(firstContinuation))
      throw new Error("DeepInfra continuation omitted history");
    expect(firstContinuation).toHaveLength(4);
    expect(object(firstContinuation[1])).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "deepinfra-read-call",
          type: "function",
          function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
        },
        {
          id: "deepinfra-edit-call",
          type: "function",
          function: { name: "edit", arguments: editArguments },
        },
      ],
    });
    expect(object(firstContinuation[2])).toMatchObject({
      role: "tool",
      tool_call_id: "deepinfra-read-call",
    });
    expect(JSON.parse(object(firstContinuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(firstContinuation[3])).toMatchObject({
      role: "tool",
      tool_call_id: "deepinfra-edit-call",
    });
    expect(JSON.parse(object(firstContinuation[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const firstHistory = await journal.conversation.readRequestCut(
      {
        ...admitted.admission.scope,
        profileId: admitted.admission.profileId,
      },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(firstHistory).toMatchObject({
      providerId: "deepinfra-chat-completions",
      accountBindingId: deepinfraSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "deepinfra-chat-completions",
            accountBindingId: deepinfraSelection.accountId,
          },
        },
        { kind: "tool-result", effectId: "deepinfra-read-call" },
        { kind: "tool-result", effectId: "deepinfra-edit-call" },
      ],
    });

    const followup = await admitControlMessage(
      runtime,
      "deepinfra-followup",
      "session-deepinfra-tool-turn",
      { text: "Report the saved tool results." },
    );
    const followupTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, followup),
      selection: deepinfraSelection,
      service: "deepinfra",
      journal,
      maxModelRequests: 1,
      toolDescriptions,
      fetcher,
    });
    expect(followupTurn).toMatchObject({
      status: "completed",
      text: "The saved read and denial remain in this history.",
    });
    expect(requestCount).toBe(3);
    const laterMessages = requestBodies[2]?.["messages"];
    if (!Array.isArray(laterMessages)) throw new Error("later DeepInfra turn omitted history");
    expect(laterMessages).toHaveLength(6);
    expect(object(laterMessages[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "deepinfra-read-call", function: { name: "read" } },
        { id: "deepinfra-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(laterMessages[2])).toMatchObject({
      role: "tool",
      tool_call_id: "deepinfra-read-call",
    });
    expect(object(laterMessages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "deepinfra-edit-call",
    });
    expect(JSON.parse(object(laterMessages[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    expect(object(laterMessages[5])).toEqual({
      role: "user",
      content: "Report the saved tool results.",
    });

    const foreignProviderAdmission = await admitControlMessage(
      runtime,
      "deepinfra-foreign-provider",
      "session-deepinfra-tool-turn",
      { text: "Do not reinterpret DeepInfra-native history." },
    );
    const beforeForeignProvider = requestCount;
    const foreignProviderTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignProviderAdmission),
      selection: deepinfraSelection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignProviderTurn).toMatchObject({ status: "context-unavailable" });
    expect(requestCount).toBe(beforeForeignProvider);

    const foreignAccountAdmission = await admitControlMessage(
      runtime,
      "deepinfra-foreign-account",
      "session-deepinfra-tool-turn",
      { text: "Do not reuse another account's DeepInfra history." },
    );
    const foreignAccountTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignAccountAdmission),
      selection: { ...deepinfraSelection, accountId: "different-deepinfra-account" },
      service: "deepinfra",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignAccountTurn).toMatchObject({ status: "context-unavailable" });
    expect(requestCount).toBe(beforeForeignProvider);

    const capacityAdmission = await admit(
      runtime,
      "deepinfra-capacity",
      "session-deepinfra-capacity",
    );
    const capacityInput = {
      admitted: await startAdmitted(journal, capacityAdmission),
      selection: deepinfraSelection,
      service: "deepinfra" as const,
      journal,
      maxModelRequests: 1,
      toolDescriptions,
      fetcher,
    };
    const capacityPromise = runAdmittedChatCompletionsFileLoop(capacityInput);
    const capacity = await capacityPromise;
    expect(capacity).toMatchObject({
      status: "provider-failed",
      toolResults: [],
      responses: [
        {
          status: "incomplete",
          error: { kind: "provider-incomplete", reason: "assistant-record-capacity-exceeded" },
        },
      ],
    });
    expect(requestCount).toBe(4);
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
    const capacityReceipt = await journal.readSubmission(capacityAdmission.admission.scope);
    expect(capacityReceipt?.effects).toHaveLength(1);
    expect(capacityReceipt?.effects).toMatchObject([
      { effectId: "__sypi_chat_completions_file_loop_round_1__", outcome: "failed" },
    ]);
    const capacitySequence = await journal.lastSequence();
    expect(runAdmittedChatCompletionsFileLoop(capacityInput)).toBe(capacityPromise);
    expect(requestCount).toBe(4);
    expect(await journal.lastSequence()).toBe(capacitySequence);
    expect(await journal.readSubmission(capacityAdmission.admission.scope)).toEqual(
      capacityReceipt,
    );
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("together tool turns preserve permissions and history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-together-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Together may read this note.\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  let editApprovals = 0;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = readOnlyRuntime(workspace, journal, () => {
      editApprovals++;
    });
    const togetherSelection = {
      accountId: "together-account-31",
      apiKey: "private-together-key-31",
      model: "synthetic-together-model",
    } as const;
    const admitted = await admit(runtime, "together-tool-turn", "session-together-tool-turn");
    const calls = [
      toolCall(0, "together-read-call", "read", { path: "allowed/notes.txt" }),
      toolCall(1, "together-edit-call", "edit", {
        path: "allowed/notes.txt",
        expectedRevision: revision(before),
        replacement: "the read-only grant must not allow this edit\n",
      }),
    ];
    const requestBodies: ControlObject[] = [];
    const requestUrls: string[] = [];
    let requestCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body was missing");
      requestCount++;
      const parsedBody = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
      if (!isObject(parsedBody)) throw new Error("provider request body was not an object");
      requestBodies.push(withoutBase(parsedBody));
      requestUrls.push(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (requestCount === 1) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { tool_calls: calls },
              finish_reason: "tool_calls",
            },
            "together-tools",
          ),
        ]);
      }
      if (requestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The note was read; the ungranted edit was refused." },
              finish_reason: "stop",
            },
            "together-final",
          ),
        ]);
      }
      if (requestCount === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The saved read and refusal remain in this history." },
              finish_reason: "stop",
            },
            "together-followup",
          ),
        ]);
      }
      throw new Error("Together tool turn issued an unexpected provider request");
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: togetherSelection,
      service: "together",
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read; the ungranted edit was refused.",
      toolResults: [
        {
          callId: "together-read-call",
          result: { status: "completed", operation: "read", text: before },
        },
        { callId: "together-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(requestCount).toBe(2);
    expect(requestUrls).toEqual([
      "https://api.together.ai/v1/chat/completions",
      "https://api.together.ai/v1/chat/completions",
    ]);
    expect(requestBodies.map((body) => body["model"])).toEqual([
      togetherSelection.model,
      togetherSelection.model,
    ]);
    expect(requestBodies).toHaveLength(2);
    expect(requestBodies.every((body) => !Object.hasOwn(body, "stream_options"))).toBe(true);
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);

    const continuation = requestBodies[1]?.["messages"];
    if (!Array.isArray(continuation)) throw new Error("Together continuation omitted history");
    expect(object(continuation[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "together-read-call", function: { name: "read" } },
        { id: "together-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(continuation[2])).toMatchObject({
      role: "tool",
      tool_call_id: "together-read-call",
    });
    expect(JSON.parse(object(continuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(continuation[3])).toMatchObject({
      role: "tool",
      tool_call_id: "together-edit-call",
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    expect(
      await journal.conversation.readRequestCut(
        scope,
        "__sypi_chat_completions_file_loop_round_2__",
      ),
    ).toMatchObject({
      providerId: "together-chat-completions",
      accountBindingId: togetherSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "together-chat-completions",
            accountBindingId: togetherSelection.accountId,
          },
        },
        { kind: "tool-result", effectId: "together-read-call" },
        { kind: "tool-result", effectId: "together-edit-call" },
      ],
    });

    const followup = await admitControlMessage(
      runtime,
      "together-followup",
      "session-together-tool-turn",
      { text: "Report the saved tool results." },
    );
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, followup),
      selection: togetherSelection,
      service: "together",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({
      status: "completed",
      text: "The saved read and refusal remain in this history.",
    });
    expect(requestCount).toBe(3);
    const laterMessages = requestBodies[2]?.["messages"];
    if (!Array.isArray(laterMessages)) throw new Error("later Together turn omitted history");
    expect(laterMessages).toHaveLength(6);
    expect(object(laterMessages[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "together-read-call", function: { name: "read" } },
        { id: "together-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(laterMessages[2])).toMatchObject({
      role: "tool",
      tool_call_id: "together-read-call",
    });
    expect(object(laterMessages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "together-edit-call",
    });
    expect(object(laterMessages[5])).toEqual({
      role: "user",
      content: "Report the saved tool results.",
    });

    const foreignProvider = await admitControlMessage(
      runtime,
      "together-foreign-provider",
      "session-together-tool-turn",
      { text: "Do not reinterpret Together-native history." },
    );
    const beforeForeignProvider = requestCount;
    const foreignProviderTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignProvider),
      selection: togetherSelection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignProviderTurn).toMatchObject({ status: "context-unavailable" });
    expect(requestCount).toBe(beforeForeignProvider);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("mistral tool turns preserve permissions and history", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mistral-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Mistral may read this note.\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  let editApprovals = 0;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = readOnlyRuntime(workspace, journal, () => {
      editApprovals++;
    });
    const mistralSelection = {
      accountId: "mistral-account-31",
      apiKey: "private-mistral-key-31",
      model: "synthetic-mistral-model",
    } as const;
    const admitted = await admit(runtime, "mistral-tool-turn", "session-mistral-tool-turn");
    const calls = [
      toolCall(0, "mistral-read-call", "read", { path: "allowed/notes.txt" }),
      toolCall(1, "mistral-edit-call", "edit", {
        path: "allowed/notes.txt",
        expectedRevision: revision(before),
        replacement: "the read-only grant must not allow this edit\n",
      }),
    ];
    const requestBodies: ControlObject[] = [];
    const requestUrls: string[] = [];
    let requestCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body was missing");
      requestCount++;
      const parsedBody = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
      if (!isObject(parsedBody)) throw new Error("provider request body was not an object");
      requestBodies.push(withoutBase(parsedBody));
      requestUrls.push(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (requestCount === 1) {
        return stream([
          chatChunk(
            { index: 0, delta: { tool_calls: calls }, finish_reason: "tool_calls" },
            "mistral-tools",
          ),
        ]);
      }
      if (requestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The note was read; the ungranted edit was refused." },
              finish_reason: "stop",
            },
            "mistral-final",
          ),
        ]);
      }
      if (requestCount === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The saved read and refusal remain in history." },
              finish_reason: "stop",
            },
            "mistral-followup",
          ),
        ]);
      }
      throw new Error("Mistral tool turn issued an unexpected provider request");
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: mistralSelection,
      service: "mistral",
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read; the ungranted edit was refused.",
      toolResults: [
        {
          callId: "mistral-read-call",
          result: { status: "completed", operation: "read", text: before },
        },
        { callId: "mistral-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(requestCount).toBe(2);
    expect(requestUrls).toEqual([
      "https://api.mistral.ai/v1/chat/completions",
      "https://api.mistral.ai/v1/chat/completions",
    ]);
    expect(requestBodies.map((body) => body["model"])).toEqual([
      mistralSelection.model,
      mistralSelection.model,
    ]);
    expect(requestBodies).toHaveLength(2);
    expect(requestBodies.every((body) => !Object.hasOwn(body, "stream_options"))).toBe(true);
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);

    const tools = requestBodies[0]?.["tools"];
    if (!Array.isArray(tools)) throw new Error("Mistral request omitted function tools");
    expect(
      tools.map((tool) =>
        isObject(tool) && isObject(tool["function"]) ? tool["function"]["strict"] : null,
      ),
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    const continuation = requestBodies[1]?.["messages"];
    if (!Array.isArray(continuation)) throw new Error("Mistral continuation omitted history");
    expect(object(continuation[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "mistral-read-call", function: { name: "read" } },
        { id: "mistral-edit-call", function: { name: "edit" } },
      ],
    });
    expect(JSON.parse(object(continuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    expect(
      await journal.conversation.readRequestCut(
        scope,
        "__sypi_chat_completions_file_loop_round_2__",
      ),
    ).toMatchObject({
      providerId: "mistral-chat-completions",
      accountBindingId: mistralSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "mistral-chat-completions",
            accountBindingId: mistralSelection.accountId,
          },
        },
        { kind: "tool-result", effectId: "mistral-read-call" },
        { kind: "tool-result", effectId: "mistral-edit-call" },
      ],
    });

    const followup = await admitControlMessage(
      runtime,
      "mistral-followup",
      "session-mistral-tool-turn",
      { text: "Report the saved tool results." },
    );
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, followup),
      selection: mistralSelection,
      service: "mistral",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({
      status: "completed",
      text: "The saved read and refusal remain in history.",
    });
    expect(requestCount).toBe(3);
    const laterMessages = requestBodies[2]?.["messages"];
    if (!Array.isArray(laterMessages)) throw new Error("later Mistral turn omitted history");
    expect(object(laterMessages[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "mistral-read-call", function: { name: "read" } },
        { id: "mistral-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(laterMessages[2])).toMatchObject({
      role: "tool",
      tool_call_id: "mistral-read-call",
    });
    expect(object(laterMessages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "mistral-edit-call",
    });
    expect(readFileSync(file, "utf8")).toBe(before);

    const foreignProvider = await admitControlMessage(
      runtime,
      "mistral-foreign-provider",
      "session-mistral-tool-turn",
      { text: "Do not reinterpret Mistral-native history." },
    );
    const foreignTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, foreignProvider),
      selection: mistralSelection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignTurn).toMatchObject({ status: "context-unavailable" });
    expect(requestCount).toBe(3);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("NVIDIA hosted file work preserves authority and native pairing", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-nvidia-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "NVIDIA may read this note.\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  let editApprovals = 0;
  try {
    const activeJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = activeJournal;
    const runtime = readOnlyRuntime(workspace, activeJournal, () => {
      editApprovals++;
    });
    const nvidiaSelection = {
      accountId: "nvidia-account-31",
      apiKey: "private-nvidia-key-31",
      model: "synthetic-nvidia-model",
    } as const;
    const admitted = await admit(runtime, "nvidia-tool-turn", "session-nvidia-tool-turn");
    const calls = [
      toolCall(0, "nvidia-read-call", "read", { path: "allowed/notes.txt" }),
      toolCall(1, "nvidia-edit-call", "edit", {
        path: "allowed/notes.txt",
        expectedRevision: revision(before),
        replacement: "the read-only grant must not allow this edit\n",
      }),
    ];
    const requests: { readonly url: string; readonly body: ControlObject }[] = [];
    let requestCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body was missing");
      const parsed = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
      if (!isObject(parsed)) throw new Error("provider request body was not an object");
      requests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        body: withoutBase(parsed),
      });
      requestCount++;
      if (requestCount === 1) {
        return stream([
          chatChunk(
            { index: 0, delta: { tool_calls: calls }, finish_reason: "tool_calls" },
            "nvidia-tools",
          ),
        ]);
      }
      if (requestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The note was read; the ungranted edit was refused." },
              finish_reason: "stop",
            },
            "nvidia-final",
          ),
        ]);
      }
      if (requestCount === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { content: "The saved call results remain paired." },
              finish_reason: "stop",
            },
            "nvidia-followup",
          ),
        ]);
      }
      throw new Error("NVIDIA hosted tool turn issued an unexpected provider request");
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection: nvidiaSelection,
      service: "nvidia",
      journal: activeJournal,
      maxModelRequests: 2,
      fetcher,
    });

    expect(turn).toMatchObject({
      status: "completed",
      text: "The note was read; the ungranted edit was refused.",
      toolResults: [
        {
          callId: "nvidia-read-call",
          result: { status: "completed", operation: "read", text: before },
        },
        { callId: "nvidia-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(requestCount).toBe(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://integrate.api.nvidia.com/v1/chat/completions",
      "https://integrate.api.nvidia.com/v1/chat/completions",
    ]);
    expect(requests).toHaveLength(2);
    expect(requests.every(({ body }) => body["model"] === nvidiaSelection.model)).toBe(true);
    expect(requests.every(({ body }) => !Object.hasOwn(body, "stream_options"))).toBe(true);
    expect(
      requests.every(({ body }) => !JSON.stringify(body).includes(nvidiaSelection.apiKey)),
    ).toBe(true);
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);

    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation)) throw new Error("NVIDIA continuation omitted history");
    expect(object(continuation[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "nvidia-read-call", function: { name: "read" } },
        { id: "nvidia-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(continuation[2])).toMatchObject({
      role: "tool",
      tool_call_id: "nvidia-read-call",
    });
    expect(JSON.parse(object(continuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(continuation[3])).toMatchObject({
      role: "tool",
      tool_call_id: "nvidia-edit-call",
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const scope = {
      ...admitted.admission.scope,
      profileId: admitted.admission.profileId,
    };
    expect(
      await activeJournal.conversation.readRequestCut(
        scope,
        "__sypi_chat_completions_file_loop_round_2__",
      ),
    ).toMatchObject({
      providerId: "nvidia-chat-completions",
      accountBindingId: nvidiaSelection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "nvidia-chat-completions",
            accountBindingId: nvidiaSelection.accountId,
          },
        },
        { kind: "tool-result", effectId: "nvidia-read-call" },
        { kind: "tool-result", effectId: "nvidia-edit-call" },
      ],
    });

    const followup = await admitControlMessage(
      runtime,
      "nvidia-followup",
      "session-nvidia-tool-turn",
      { text: "Report the saved tool results." },
    );
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, followup),
      selection: nvidiaSelection,
      service: "nvidia",
      journal: activeJournal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({
      status: "completed",
      text: "The saved call results remain paired.",
    });
    expect(requestCount).toBe(3);
    const laterMessages = requests[2]?.body["messages"];
    if (!Array.isArray(laterMessages)) throw new Error("later NVIDIA turn omitted history");
    expect(object(laterMessages[1])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "nvidia-read-call", function: { name: "read" } },
        { id: "nvidia-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(laterMessages[2])).toMatchObject({
      role: "tool",
      tool_call_id: "nvidia-read-call",
    });
    expect(object(laterMessages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "nvidia-edit-call",
    });

    for (const [sequenceId, service, selectedAccountId] of [
      ["nvidia-foreign-service", "openai", nvidiaSelection.accountId],
      ["nvidia-foreign-account", "nvidia", "another-nvidia-account"],
    ] as const) {
      const foreign = await admitControlMessage(runtime, sequenceId, "session-nvidia-tool-turn", {
        text: "Do not reinterpret NVIDIA-native history.",
      });
      const rejected = await runAdmittedChatCompletionsFileLoop({
        admitted: await startAdmitted(journal, foreign),
        selection: { ...nvidiaSelection, accountId: selectedAccountId },
        service,
        journal: activeJournal,
        maxModelRequests: 1,
        fetcher,
      });
      expect(rejected).toMatchObject({ status: "context-unavailable" });
      expect(requestCount).toBe(3);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("Moonshot tool turns preserve thinking history and file authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-moonshot-file-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "Moonshot may read this note.\n";
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, before);
  let journal: OpenJournal | undefined;
  let editApprovals = 0;
  try {
    const activeJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = activeJournal;
    const runtime = readOnlyRuntime(workspace, activeJournal, () => {
      editApprovals++;
    });
    const moonshotSelection = {
      accountId: "moonshot-account-31",
      apiKey: "private-moonshot-key-31",
      model: "kimi-k2.6",
    } as const;
    const admitted = await admit(runtime, "moonshot-tool-turn", "session-moonshot-tool-turn");
    const calls = [
      toolCall(0, "moonshot-read-call", "read", { path: "allowed/notes.txt" }),
      toolCall(1, "moonshot-edit-call", "edit", {
        path: "allowed/notes.txt",
        expectedRevision: revision(before),
        replacement: "the read-only grant must deny this edit\n",
      }),
    ];
    const requests: { readonly url: string; readonly body: ControlObject }[] = [];
    let requestCount = 0;
    let signalFirstProviderRequest: (() => void) | undefined;
    const firstProviderRequest = new Promise<void>((resolve) => {
      signalFirstProviderRequest = resolve;
    });
    let releaseFirstProviderResponse: ((response: Response) => void) | undefined;
    const firstProviderResponse = new Promise<Response>((resolve) => {
      releaseFirstProviderResponse = resolve;
    });
    const fetcher: typeof fetch = async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body was missing");
      const parsed = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
      if (!isObject(parsed)) throw new Error("provider request body was not an object");
      requests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        body: withoutBase(parsed),
      });
      requestCount++;
      if (requestCount === 1) {
        signalFirstProviderRequest?.();
        return firstProviderResponse;
      }
      if (requestCount === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning_content: "The read succeeded and the edit was denied.",
                content: "The note remains unchanged.",
              },
              finish_reason: "stop",
            },
            "moonshot-final",
          ),
        ]);
      }
      if (requestCount === 3) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                reasoning_content: "Use the retained provider history.",
                content: "Later answer.",
              },
              finish_reason: "stop",
            },
            "moonshot-followup",
          ),
        ]);
      }
      throw new Error("Moonshot tool turn issued an unexpected provider request");
    };
    const moonshot = {
      service: "moonshot" as const,
      moonshot: {
        thinking: { type: "enabled", keep: "all" },
        maxCompletionTokens: 32_768,
        responseMode: "sse" as const,
        cacheWriteTtl: "1h" as const,
      },
    } as const;
    const turnInput = {
      admitted: await startAdmitted(activeJournal, admitted),
      selection: moonshotSelection,
      ...moonshot,
      journal: activeJournal,
      maxModelRequests: 2,
      fetcher,
    };
    const originalPromise = runAdmittedChatCompletionsFileLoop(turnInput);
    await firstProviderRequest;
    const repeatedPromise = runAdmittedChatCompletionsFileLoop(turnInput);
    const samePromise = repeatedPromise === originalPromise;
    const release = releaseFirstProviderResponse;
    if (!release) throw new Error("Moonshot provider response was not ready to release");
    release(
      stream([
        chatChunk(
          {
            index: 0,
            delta: {
              role: "assistant",
              reasoning_content: "Read the note; the edit is not authorized.",
              tool_calls: calls,
            },
            finish_reason: "tool_calls",
          },
          "moonshot-tools",
        ),
      ]),
    );
    const [turn, repeatedTurn] = await Promise.all([originalPromise, repeatedPromise]);
    expect(samePromise).toBe(true);
    expect(repeatedTurn).toBe(turn);

    expect(turn).toMatchObject({
      status: "completed",
      text: "The note remains unchanged.",
      toolResults: [
        {
          callId: "moonshot-read-call",
          result: { status: "completed", operation: "read", text: before },
        },
        { callId: "moonshot-edit-call", result: { status: "denied", reason: "policy" } },
      ],
    });
    expect(requestCount).toBe(2);
    expect(requests).toHaveLength(2);
    expect(requests.every(({ url }) => url === "https://api.moonshot.ai/v1/chat/completions")).toBe(
      true,
    );
    expect(requests.every(({ body }) => body["model"] === "kimi-k2.6")).toBe(true);
    expect(requests.map(({ body }) => body)).toMatchObject([
      {
        thinking: { type: "enabled", keep: "all" },
        max_completion_tokens: 32_768,
        prompt_cache_options: { mode: "implicit", ttl: "1h" },
        stream_options: { include_usage: true },
      },
      {
        thinking: { type: "enabled", keep: "all" },
        max_completion_tokens: 32_768,
        prompt_cache_options: { mode: "implicit", ttl: "1h" },
        stream_options: { include_usage: true },
      },
    ]);
    expect(requests.every(({ body }) => body["stream"] === true)).toBe(true);
    expect(requests.every(({ body }) => !Object.hasOwn(body, "max_tokens"))).toBe(true);
    expect(editApprovals).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);

    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation)) throw new Error("Moonshot continuation omitted history");
    expect(object(continuation[1])).toMatchObject({
      role: "assistant",
      content: "",
      reasoning_content: "Read the note; the edit is not authorized.",
      tool_calls: [
        { id: "moonshot-read-call", function: { name: "read" } },
        { id: "moonshot-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(continuation[2])).toMatchObject({
      role: "tool",
      tool_call_id: "moonshot-read-call",
    });
    expect(JSON.parse(object(continuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(object(continuation[3])).toMatchObject({
      role: "tool",
      tool_call_id: "moonshot-edit-call",
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const later = await admitControlMessage(
      runtime,
      "moonshot-followup",
      "session-moonshot-tool-turn",
      {
        text: "Continue this conversation.",
      },
    );
    const laterTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, later),
      selection: moonshotSelection,
      ...moonshot,
      journal: activeJournal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(laterTurn).toMatchObject({ status: "completed", text: "Later answer." });
    expect(requestCount).toBe(3);
    const laterMessages = requests[2]?.body["messages"];
    if (!Array.isArray(laterMessages)) throw new Error("Moonshot later turn omitted history");
    expect(
      laterMessages.filter((message) => isObject(message) && message["role"] === "assistant"),
    ).toMatchObject([
      { reasoning_content: "Read the note; the edit is not authorized." },
      { reasoning_content: "The read succeeded and the edit was denied." },
    ]);

    const changedSettings = await admitControlMessage(
      runtime,
      "moonshot-changed-cache-ttl",
      "session-moonshot-tool-turn",
      { text: "Do not reuse opaque history under changed provider settings." },
    );
    const unavailable = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, changedSettings),
      selection: moonshotSelection,
      ...moonshot,
      moonshot: { ...moonshot.moonshot, cacheWriteTtl: "5m" },
      journal: activeJournal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(unavailable).toMatchObject({ status: "context-unavailable" });
    expect(requestCount).toBe(3);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("stopped Chat Completions text continues in the next message without settling unknown effects", async () => {
  const temporary = mkdtempSync(
    join(realpathSync(tmpdir()), "sypi-stopped-chat-completions-text-"),
  );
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
    const admitted = await admit(runtime, "stopped-text", "session-stopped-chat");

    const stoppedSelection = {
      accountId: "stopped-chat-completions-account",
      apiKey: "stopped-chat-completions-key",
      model: "deepseek-chat",
    };
    const stop = new AbortController();
    let requests = 0;
    const input = {
      admitted: await startAdmitted(monitoredJournal, admitted),
      selection: stoppedSelection,
      journal: monitoredJournal,
      maxModelRequests: 2,
      service: "deepseek" as const,
      thinking: { enabled: true, effort: "high" as const },
      signal: stop.signal,
      onProgress: (text: string) => {
        if (text === "Stopped Chat Completions text.") stop.abort();
      },
      fetcher: async (): Promise<Response> => {
        requests++;
        const chunks = [
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", reasoning_content: "private reasoning" },
              finish_reason: null,
            },
            "stopped-chat",
          ),
          chatChunk(
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "unfinished-call",
                    type: "function",
                    function: { name: "read", arguments: '{"path":"' },
                  },
                ],
              },
              finish_reason: null,
            },
            "stopped-chat",
          ),
          chatChunk(
            { index: 0, delta: { content: "Stopped Chat Completions text." }, finish_reason: null },
            "stopped-chat",
          ),
        ];
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stop.signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
                once: true,
              });
              controller.enqueue(new TextEncoder().encode(chunks.map(sse).join("")));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    };
    const turnPromise = runAdmittedChatCompletionsFileLoop(input);
    expect(runAdmittedChatCompletionsFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn).toMatchObject({
      status: "stopped",
      toolResults: [],
      responses: [{ status: "unknown", text: "Stopped Chat Completions text." }],
    });
    expect(requests).toBe(1);

    const submissionScope = admitted.admission.scope;
    const receipt = await openedJournal.readSubmission(submissionScope);
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({
      effectId: "__sypi_chat_completions_file_loop_round_1__",
      outcome: null,
      recovery: "outcome-unknown",
    });
    const conversationScope = {
      ...submissionScope,
      profileId: admitted.admission.profileId,
    };
    const firstCut = await openedJournal.conversation.readRequestCut(
      conversationScope,
      "__sypi_chat_completions_file_loop_round_1__",
    );
    if (!firstCut)
      throw new Error("Chat Completions request did not capture its canonical history");
    expect(await openedJournal.conversation.readLatestAssistantText(conversationScope)).toBe(
      "Stopped Chat Completions text.",
    );
    await expect(
      openedJournal.conversation.captureRequestCut({
        ...conversationScope,
        providerId: firstCut.providerId,
        accountBindingId: stoppedSelection.accountId,
        requestId: "__sypi_chat_completions_file_loop_round_2__",
      }),
    ).rejects.toThrow("completed conversation submissions cannot start another request");
    expect(persistedAssistantRecord).toMatchObject({
      ...conversationScope,
      kind: "assistant-message",
      content: { text: "Stopped Chat Completions text." },
      provider: {
        providerId: firstCut.providerId,
        accountBindingId: stoppedSelection.accountId,
        opaque: { role: "assistant", content: "Stopped Chat Completions text." },
      },
    });
    expect(persistedAssistantRecord?.provider?.opaque).toEqual({
      role: "assistant",
      content: "Stopped Chat Completions text.",
    });
    await expect(
      openedJournal.conversation.readLatestAssistantText({
        ...conversationScope,
        profileId: "other-profile",
      }),
    ).rejects.toThrow("conversation submission is already bound to another profile");
    expect(await openedJournal.readSubmission(submissionScope)).toEqual(receipt);
    expect(requests).toBe(1);

    const followupBodies: ControlObject[] = [];
    const followup = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(
        monitoredJournal,
        await admit(runtime, "after-stop", "session-stopped-chat"),
      ),
      selection: stoppedSelection,
      journal: monitoredJournal,
      maxModelRequests: 1,
      service: "deepseek",
      thinking: { enabled: true, effort: "high" },
      fetcher: async (_url, init): Promise<Response> => {
        followupBodies.push(JSON.parse(init?.body as string) as ControlObject);
        const chunk = chatChunk(
          {
            index: 0,
            delta: { role: "assistant", reasoning_content: "next", content: "Continued." },
            finish_reason: "stop",
          },
          "continued-chat",
        );
        return new Response(`${sse(chunk)}data: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    expect(followup).toMatchObject({ status: "completed", text: "Continued." });
    expect(followupBodies).toHaveLength(1);
    expect(JSON.stringify(followupBodies[0]?.["messages"])).toContain(
      "Stopped Chat Completions text.",
    );
    expect((await openedJournal.readSubmission(submissionScope))?.effects[0]?.outcome).toBeNull();
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("oversized stopped Chat Completions text closes the turn without a canonical record", async () => {
  const temporary = mkdtempSync(
    join(realpathSync(tmpdir()), "sypi-stopped-chat-completions-text-"),
  );
  // A trailing dot keeps the loop guard from scanning the whole filler on every chunk.
  const largeText = `${"x".repeat(599_999)}.`;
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
    const admitted = await admit(runtime, "stopped-text", "session-stopped-chat");

    const stoppedSelection = {
      accountId: "stopped-chat-completions-account",
      apiKey: "stopped-chat-completions-key",
      model: "deepseek-chat",
    };
    const stop = new AbortController();
    let requests = 0;
    const input = {
      admitted: await startAdmitted(monitoredJournal, admitted),
      selection: stoppedSelection,
      journal: monitoredJournal,
      maxModelRequests: 2,
      service: "deepseek" as const,
      thinking: { enabled: true, effort: "high" as const },
      signal: stop.signal,
      onProgress: (text: string) => {
        if (text === largeText) stop.abort();
      },
      fetcher: async (): Promise<Response> => {
        requests++;
        const chunks = [
          chatChunk(
            { index: 0, delta: { role: "assistant", content: largeText }, finish_reason: null },
            "stopped-chat",
          ),
        ];
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stop.signal.addEventListener("abort", () => controller.error(new Error("stopped")), {
                once: true,
              });
              controller.enqueue(new TextEncoder().encode(chunks.map(sse).join("")));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    };
    const turnPromise = runAdmittedChatCompletionsFileLoop(input);
    expect(runAdmittedChatCompletionsFileLoop(input)).toBe(turnPromise);
    const turn = await turnPromise;
    expect(turn.status).toBe("stopped");
    expect(turn.toolResults).toEqual([]);
    expect(turn.responses[0]?.status).toBe("unknown");
    expect(turn.responses[0]?.text.length).toBe(largeText.length);
    expect(requests).toBe(1);

    const submissionScope = admitted.admission.scope;
    const receipt = await openedJournal.readSubmission(submissionScope);
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({
      effectId: "__sypi_chat_completions_file_loop_round_1__",
      outcome: null,
      recovery: "outcome-unknown",
    });
    const conversationScope = {
      ...submissionScope,
      profileId: admitted.admission.profileId,
    };
    const firstCut = await openedJournal.conversation.readRequestCut(
      conversationScope,
      "__sypi_chat_completions_file_loop_round_1__",
    );
    if (!firstCut)
      throw new Error("Chat Completions request did not capture its canonical history");
    expect(
      await openedJournal.conversation.readLatestAssistantText(conversationScope),
    ).toBeUndefined();
    await expect(
      openedJournal.conversation.captureRequestCut({
        ...conversationScope,
        providerId: firstCut.providerId,
        accountBindingId: stoppedSelection.accountId,
        requestId: "__sypi_chat_completions_file_loop_round_2__",
      }),
    ).rejects.toThrow("completed conversation submissions cannot start another request");
    expect(persistedAssistantRecord).toBeUndefined();
    await expect(
      openedJournal.conversation.readLatestAssistantText({
        ...conversationScope,
        profileId: "other-profile",
      }),
    ).rejects.toThrow("conversation submission is already bound to another profile");
    expect(await openedJournal.readSubmission(submissionScope)).toEqual(receipt);
    expect(requests).toBe(1);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

// The scenarios run in order, each with provider turns and SQLite journal-worker round trips:
// about 0.5 s alone, but full-suite CI load slows it past the 5 s default.
it("Chat Completions MCP calls preserve admitted binding without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chat-mcp-file-turn-"));
  const workspace = join(directory, "workspace");
  mkdirSync(workspace, { recursive: true });
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(directory, "journal.sqlite"));
    const activeJournal = journal;
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal: activeJournal,
    });
    const anonymousSelection = {
      accountId: "local-mcp-account",
      apiKey: "",
      model: "local-mcp-model",
    } as const;
    const local = {
      endpoint: "http://127.0.0.1:1234/v1/chat/completions",
      capabilities: "functions",
      responseMode: "sse",
    } as const;
    const inputSchema = {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    } satisfies ControlObject;

    const barrierObservations: {
      mode: string;
      runError: unknown;
      replayError: unknown;
      replayMatches: boolean;
      status: string | undefined;
      providerCalls: number;
      intentBarrierReached: boolean;
      contributorCalls: number;
      outcome: string | null | undefined;
      invocationParams: (ControlValue | undefined)[];
      authorizationCalls: number;
      selectedDefinitions: ControlValue[];
      definitionSources: string[];
    }[] = [];
    for (const mode of [
      "permit",
      "missing",
      "throw",
      "revoked",
      "mismatch",
      "unselected",
      "duplicate",
      "builtin-alias",
      "unknown",
      "cancel",
      "disabled",
      "disabled-before",
      "replaced",
      "intent-control",
      "intent-disable",
      "intent-replace",
      "contributor-disable",
    ] as const) {
      const catalogue = new CurrentMcpCatalogue("tools");
      let discoveryAuthority = true;
      let invocationController: AbortController | undefined;
      const invocationParams: (ControlValue | undefined)[] = [];
      const createTransport = (): CurrentMcpTransport => {
        let closed = false;
        const frames: Uint8Array[] = [];
        let receiver: ((frame: Uint8Array) => void) | undefined;
        let rejectReceiver: ((reason: Error) => void) | undefined;
        const push = (frame: Uint8Array) => {
          if (closed) throw new Error("closed");
          if (receiver) {
            const deliver = receiver;
            receiver = undefined;
            rejectReceiver = undefined;
            deliver(frame);
          } else {
            frames.push(frame);
          }
        };
        return {
          send: async (frame) => {
            if (closed) throw new Error("closed");
            const request = parseRpcEnvelope(frame);
            if (request.kind !== "request") return;
            if (request.method === "initialize") {
              push(
                encodeRpcResponse(request.id, {
                  result: {
                    protocolVersion: "2025-11-25",
                    serverInfo: { name: "synthetic", version: "1" },
                    capabilities: { tools: {} },
                  },
                }),
              );
            } else if (request.method === "tools/list") {
              push(
                encodeRpcResponse(request.id, {
                  result: {
                    tools: [
                      {
                        name: "echo",
                        description: "Echo selected input",
                        inputSchema,
                      },
                    ],
                  },
                }),
              );
            } else if (request.method === "tools/call") {
              invocationParams.push(request.params);
              if (mode === "cancel") invocationController?.abort();
              if (mode === "unknown") {
                push(
                  // A reply to some other request leaves this call's outcome unknown.
                  encodeRpcResponse("foreign", {
                    error: { code: -32001, message: "synthetic unknown outcome" },
                  }),
                );
              } else {
                push(
                  encodeRpcResponse(request.id, {
                    result: { content: [{ type: "text", text: "safe" }] },
                  }),
                );
              }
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
        const [entry] = await catalogue.enable({
          source: "selected-server",
          context: "workspace",
          account: "synthetic",
          version: "1",
          generation: "1",
          enabled: true,
          signal: new AbortController().signal,
          isCurrentAuthority: () => discoveryAuthority,
          createTransport,
        });
        if (!entry) throw new Error("missing selected MCP tool");
        if (mode === "disabled-before") catalogue.disable();
        const admitted = await admit(runtime, `chat-mcp-${mode}`, `session-chat-mcp-${mode}`);
        invocationController = new AbortController();
        const authorizationInputs: Parameters<
          NonNullable<SelectedMcpTool["authorizeInvocation"]>
        >[0][] = [];
        const binding: SelectedMcpTool = {
          alias: mode === "builtin-alias" ? "write" : "selected_echo",
          catalogue,
          entry,
          execution: {
            ...admitted.execution,
            ...(mode === "mismatch" ? { configRevision: "different-revision" } : {}),
          },
          ...(mode === "missing"
            ? {}
            : {
                authorizeInvocation: (input) => {
                  authorizationInputs.push(input);
                  if (mode === "throw") throw new Error("authority unavailable");
                  return mode !== "revoked";
                },
              }),
        };
        const intentBarrier =
          mode === "intent-control" || mode === "intent-disable" || mode === "intent-replace";
        let intentBarrierReached = false;
        let contributorCalls = 0;
        const requestJournal = intentBarrier
          ? new Proxy(activeJournal, {
              get(target, property) {
                if (property === "recordIntent") {
                  return async (...args: Parameters<OpenJournal["recordIntent"]>) => {
                    const receipt = await target.recordIntent(...args);
                    if (args[1].startsWith("__sypi_chat_completions_file_loop_round_")) {
                      await Promise.resolve();
                      intentBarrierReached = true;
                      if (mode === "intent-disable") catalogue.disable();
                      if (mode === "intent-replace") {
                        await catalogue.enable({
                          source: "selected-server",
                          context: "workspace",
                          account: "synthetic",
                          version: "1",
                          generation: "2",
                          enabled: true,
                          signal: new AbortController().signal,
                          isCurrentAuthority: () => discoveryAuthority,
                          createTransport,
                        });
                      }
                    }
                    return receipt;
                  };
                }
                const value: unknown = Reflect.get(target, property, target);
                return typeof value === "function" ? value.bind(target) : value;
              },
            })
          : activeJournal;
        const requestBodies: ControlObject[] = [];
        const mcpDefinitionSources: string[] = [];
        let providerCalls = 0;
        let bindingMutation: boolean | undefined;
        const fetcher: typeof fetch = async (_input, init) => {
          if (typeof init?.body !== "string") throw new Error("provider request body was missing");
          const parsedBody = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
          if (!isObject(parsedBody)) throw new Error("provider request body was not an object");
          requestBodies.push(withoutBase(parsedBody));
          providerCalls++;
          if (intentBarrier || mode === "contributor-disable") {
            return stream([
              chatChunk(
                {
                  index: 0,
                  delta: { role: "assistant", content: "Current declarations permitted." },
                  finish_reason: "stop",
                },
                `chatcmpl-mcp-${mode}-final`,
              ),
            ]);
          }
          if (providerCalls === 1) {
            if (mode === "permit")
              bindingMutation = Reflect.set(
                binding.execution,
                "profileId",
                "mutated-after-capture",
              );
            if (mode === "disabled") discoveryAuthority = false;
            if (mode === "replaced") {
              await catalogue.enable({
                source: "selected-server",
                context: "workspace",
                account: "synthetic",
                version: "1",
                generation: "2",
                enabled: true,
                signal: new AbortController().signal,
                isCurrentAuthority: () => discoveryAuthority,
                createTransport,
              });
            }
            return stream([
              chatChunk(
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    tool_calls: [toolCall(0, `call-${mode}`, "selected_echo", { text: "safe" })],
                  },
                  finish_reason: "tool_calls",
                },
                `chatcmpl-mcp-${mode}-tool`,
              ),
            ]);
          }
          if (providerCalls === 2) {
            return stream([
              chatChunk(
                {
                  index: 0,
                  delta: { role: "assistant", content: "The selected tool was handled." },
                  finish_reason: "stop",
                },
                `chatcmpl-mcp-${mode}-final`,
              ),
            ]);
          }
          throw new Error("Chat Completions request was unexpectedly repeated");
        };
        const toolBindings =
          mode === "unselected" ? [] : mode === "duplicate" ? [binding, binding] : [binding];
        await startAdmitted(requestJournal, admitted);
        const run = () =>
          runAdmittedChatCompletionsFileLoop({
            admitted,
            selection: anonymousSelection,
            service: "local",
            local,
            journal: requestJournal,
            maxModelRequests: 2,
            ...(invocationController === undefined ? {} : { signal: invocationController.signal }),
            fetcher,
            mcpTools: toolBindings,
            recordContributors: (observation) => {
              contributorCalls++;
              if (mode === "contributor-disable") catalogue.disable();
              if (observation.effectId.endsWith("_1__")) {
                mcpDefinitionSources.push(
                  ...observation.contributors
                    .filter((contributor) => contributor.redacted.kind === "tool-definition")
                    .map((contributor) => contributor.sourceId),
                );
              }
            },
          });

        let turn: Awaited<ReturnType<typeof run>> | undefined;
        let runError: unknown;
        try {
          turn = await run();
        } catch (error) {
          runError = error;
        }
        let bindingRestore: boolean | undefined;
        if (mode === "permit") {
          bindingRestore = Reflect.set(
            binding.execution,
            "profileId",
            admitted.execution.profileId,
          );
        }
        let replay: Awaited<ReturnType<typeof run>> | undefined;
        let replayError: unknown;
        try {
          replay = await run();
        } catch (error) {
          replayError = error;
        }

        if (intentBarrier || mode === "contributor-disable") {
          const recorded = await activeJournal.readSubmission(admitted.admission.scope);
          const requestEffect = recorded?.effects.find(
            (effect) => effect.effectId === "__sypi_chat_completions_file_loop_round_1__",
          );
          const tools = requestBodies[0]?.["tools"];
          barrierObservations.push({
            mode,
            runError,
            replayError,
            replayMatches: replay === turn,
            status: turn?.status,
            providerCalls,
            intentBarrierReached,
            contributorCalls,
            outcome: requestEffect?.outcome,
            invocationParams,
            authorizationCalls: authorizationInputs.length,
            selectedDefinitions: Array.isArray(tools)
              ? tools.filter((tool) => {
                  const fn = isObject(tool) ? tool["function"] : undefined;
                  return isObject(fn) && fn["name"] === "selected_echo";
                })
              : [],
            definitionSources: mcpDefinitionSources,
          });
          continue;
        }

        const aliasRejected = mode === "duplicate" || mode === "builtin-alias";
        const unknownOutcome = mode === "unknown" || mode === "cancel";
        const refusal =
          mode === "missing" ||
          mode === "throw" ||
          mode === "revoked" ||
          mode === "mismatch" ||
          mode === "disabled" ||
          mode === "disabled-before" ||
          mode === "replaced";
        const expectedRunError = aliasRejected
          ? "MCP tool alias is invalid or duplicated"
          : undefined;
        const expectedStatus = aliasRejected
          ? undefined
          : unknownOutcome
            ? "reconciliation-required"
            : "completed";
        const expectedReason = unknownOutcome ? "tool-outcome" : undefined;
        const expectedProviderCalls = aliasRejected ? 0 : unknownOutcome ? 1 : 2;
        const expectsToolCall = mode === "permit" || unknownOutcome;
        const expectedAuthorizationInput = {
          entry,
          arguments: { text: "safe" },
          execution: admitted.execution,
          scope: admitted.admission.scope,
        };
        const expectedAuthorizationInputs =
          mode === "permit"
            ? [expectedAuthorizationInput, expectedAuthorizationInput]
            : mode === "throw" || mode === "revoked" || unknownOutcome
              ? [expectedAuthorizationInput]
              : [];
        const expectedInvocationParams = expectsToolCall
          ? [{ name: "echo", arguments: { text: "safe" }, _meta: anyMeta }]
          : [];
        const firstTools = requestBodies[0]?.["tools"];
        const selectedDefinition = Array.isArray(firstTools)
          ? firstTools.find(
              (tool) =>
                isObject(tool) &&
                isObject(tool["function"]) &&
                tool["function"]["name"] === "selected_echo",
            )
          : undefined;
        const expectedDefinition =
          aliasRejected || mode === "unselected" || mode === "disabled-before"
            ? undefined
            : {
                type: "function",
                function: {
                  name: "selected_echo",
                  description: "Echo selected input",
                  parameters: inputSchema,
                },
              };
        const messages = requestBodies[1]?.["messages"];
        const assistantMessage = Array.isArray(messages) ? messages[1] : undefined;
        const toolMessage = Array.isArray(messages) ? messages[2] : undefined;
        const toolMessageObject = isObject(toolMessage) ? toolMessage : undefined;
        const serializedToolResult = toolMessageObject?.["content"];
        const toolResultContent =
          typeof serializedToolResult === "string"
            ? parseControlFrame(new TextEncoder().encode(`${serializedToolResult}\n`)).value
            : undefined;
        const callId = `call-${mode}`;
        const expectedAssistantMessage =
          expectedProviderCalls === 2
            ? {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: callId,
                    type: "function",
                    function: { name: "selected_echo", arguments: '{"text":"safe"}' },
                  },
                ],
              }
            : undefined;
        const expectedToolMessage =
          expectedProviderCalls === 2 ? { role: "tool", tool_call_id: callId } : undefined;
        const expectedToolResult =
          mode === "permit"
            ? {
                status: "completed",
                operation: "mcp-tool",
                value: { content: [{ type: "text", text: "safe" }] },
              }
            : refusal
              ? { status: "denied", reason: "policy" }
              : mode === "unselected"
                ? {
                    status: "denied",
                    reason: "policy",
                    detail:
                      "Not run: there is no tool with that name in this session. Correct the call and send it again.",
                  }
                : undefined;
        const expectedTurnToolResults = aliasRejected
          ? undefined
          : mode === "permit"
            ? [{ callId, result: expectedToolResult }]
            : refusal || mode === "unselected"
              ? [{ callId, result: expectedToolResult }]
              : [];
        const recorded = await activeJournal.readSubmission(admitted.admission.scope);
        const callEffect = recorded?.effects.find((effect) => effect.effectId === callId);
        const expectedEffectOutcome =
          mode === "permit"
            ? "completed"
            : mode === "throw" ||
                mode === "revoked" ||
                mode === "disabled" ||
                mode === "disabled-before" ||
                mode === "replaced"
              ? "cancelled"
              : unknownOutcome
                ? null
                : undefined;
        const expectedEffectRecovery = unknownOutcome ? "outcome-unknown" : expectedEffectOutcome;
        const expectedDefinitionSources = aliasRejected
          ? []
          : mode === "unselected" || mode === "disabled-before"
            ? [
                "builtin-tool-v1:read",
                "builtin-tool-v1:edit",
                "builtin-tool-v1:search",
                "builtin-tool-v1:workspace_search",
                "builtin-tool-v1:glob",
                "builtin-tool-v1:todo",
                "builtin-tool-v1:har",
              ]
            : [
                "builtin-tool-v1:read",
                "builtin-tool-v1:edit",
                "builtin-tool-v1:search",
                "builtin-tool-v1:workspace_search",
                "builtin-tool-v1:glob",
                "builtin-tool-v1:todo",
                "builtin-tool-v1:har",
                "unknown",
              ];
        const runErrorIsTypeError = runError instanceof TypeError;
        const runErrorMessage = runError instanceof Error ? runError.message : undefined;
        const replayErrorIsTypeError = replayError instanceof TypeError;
        const replayErrorMessage = replayError instanceof Error ? replayError.message : undefined;
        const observedReason = turn && "reason" in turn ? turn.reason : undefined;
        const observedText = turn?.status === "completed" ? turn.text : undefined;
        const expectedText =
          expectedStatus === "completed" ? "The selected tool was handled." : undefined;
        const observedToolMessage =
          toolMessageObject === undefined
            ? undefined
            : { role: toolMessageObject["role"], tool_call_id: toolMessageObject["tool_call_id"] };
        const expectedBindingMutation = mode === "permit" ? true : undefined;
        const expectedDiscoveryAuthority = mode !== "disabled";

        expect(runErrorIsTypeError).toBe(aliasRejected);
        expect(runErrorMessage).toBe(expectedRunError);
        expect(replayErrorIsTypeError).toBe(aliasRejected);
        expect(replayErrorMessage).toBe(expectedRunError);
        expect(replay).toBe(turn);
        expect(turn?.status).toBe(expectedStatus);
        expect(observedReason).toBe(expectedReason);
        expect(observedText).toBe(expectedText);
        expect(providerCalls).toBe(expectedProviderCalls);
        expect(requestBodies.map((body) => body["model"])).toEqual(
          Array.from({ length: expectedProviderCalls }, () => anonymousSelection.model),
        );
        expect(selectedDefinition).toEqual(expectedDefinition);
        expect(
          requestBodies.map((body) => {
            const tools = body["tools"];
            return Array.isArray(tools)
              ? tools.flatMap((tool) => {
                  const fn = isObject(tool) ? tool["function"] : undefined;
                  return isObject(fn) ? [fn["name"]] : [];
                })
              : [];
          }),
        ).toEqual(
          Array.from({ length: expectedProviderCalls }, (_, index) => [
            "read",
            "edit",
            "search",
            "workspace_search",
            "glob",
            "todo",
            "har",
            ...(mode === "unselected" ||
            mode === "disabled-before" ||
            (index > 0 && (mode === "disabled" || mode === "replaced"))
              ? []
              : ["selected_echo"]),
          ]),
        );
        expect(mcpDefinitionSources).toEqual(expectedDefinitionSources);
        expect(turn?.toolResults).toEqual(expectedTurnToolResults);
        expect(invocationParams).toEqual(expectedInvocationParams);
        expect(authorizationInputs).toEqual(expectedAuthorizationInputs);
        expect(bindingMutation).toBe(expectedBindingMutation);
        expect(bindingRestore).toBe(expectedBindingMutation);
        expect(discoveryAuthority).toBe(expectedDiscoveryAuthority);
        expect(callEffect?.outcome).toBe(expectedEffectOutcome);
        expect(callEffect?.recovery).toBe(expectedEffectRecovery);
        expect(assistantMessage).toEqual(expectedAssistantMessage);
        expect(observedToolMessage).toEqual(expectedToolMessage);
        expect(toolResultContent).toEqual(expectedToolResult);
      } finally {
        catalogue.disable();
      }
    }
    expect(barrierObservations).toEqual(
      ["intent-control", "intent-disable", "intent-replace", "contributor-disable"].map((mode) => ({
        mode,
        runError: undefined,
        replayError: undefined,
        replayMatches: true,
        status: mode === "intent-control" ? "completed" : "context-unavailable",
        providerCalls: mode === "intent-control" ? 1 : 0,
        intentBarrierReached: mode !== "contributor-disable",
        contributorCalls: 1,
        outcome: mode === "intent-control" ? "completed" : "cancelled",
        invocationParams: [],
        authorizationCalls: 0,
        selectedDefinitions:
          mode === "intent-control"
            ? [
                {
                  type: "function",
                  function: {
                    name: "selected_echo",
                    description: "Echo selected input",
                    parameters: inputSchema,
                  },
                },
              ]
            : [],
        definitionSources: [
          "builtin-tool-v1:read",
          "builtin-tool-v1:edit",
          "builtin-tool-v1:search",
          "builtin-tool-v1:workspace_search",
          "builtin-tool-v1:glob",
          "builtin-tool-v1:todo",
          "builtin-tool-v1:har",
          "unknown",
        ],
      })),
    );
  } finally {
    await journal?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

type ChatMcpPrivacyMode =
  | "permit"
  | "revoked"
  | "input-literal"
  | "input-escaped"
  | "result-literal"
  | "result-escaped"
  | "error-literal"
  | "error-escaped"
  | "declaration-literal"
  | "declaration-escaped";

interface ChatMcpPrivacyFixture {
  readonly run: () => ReturnType<typeof runAdmittedChatCompletionsFileLoop>;
  readonly bodies: readonly ControlObject[];
  readonly invocations: readonly (ControlValue | undefined)[];
  readonly progress: readonly string[];
  readonly persistedRecords: readonly ConversationRecord[];
  readonly apiKey: string;
  readonly reflection: string;
  readonly journal: OpenJournal;
  readonly admitted: Parameters<typeof runAdmittedChatCompletionsFileLoop>[0]["admitted"];
  readonly accountId: string;
}

async function withChatMcpPrivacyCase(
  mode: ChatMcpPrivacyMode,
  assertOutcome: (fixture: ChatMcpPrivacyFixture) => void | Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chat-mcp-privacy-"));
  const workspace = join(directory, "workspace");
  mkdirSync(workspace);
  const apiKey = 'synthetic-"selected\\credential';
  const reflection = mode.endsWith("-escaped") ? JSON.stringify(apiKey).slice(1, -1) : apiKey;
  const selected = { accountId: "synthetic-stepfun", apiKey, model: "synthetic-stepfun" };
  const catalogue = new CurrentMcpCatalogue("tools");
  const frames: Uint8Array[] = [];
  let receiver: ((frame: Uint8Array) => void) | undefined;
  let rejectReceiver: ((error: Error) => void) | undefined;
  let journal: OpenJournal | undefined;
  const invocations: (ControlValue | undefined)[] = [];
  const bodies: ControlObject[] = [];
  const progress: string[] = [];
  const persistedRecords: ConversationRecord[] = [];
  const push = (frame: Uint8Array) => {
    if (receiver) {
      const deliver = receiver;
      receiver = undefined;
      rejectReceiver = undefined;
      deliver(frame);
    } else frames.push(frame);
  };
  const transport: CurrentMcpTransport = {
    send: async (frame) => {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") return;
      if (request.method === "initialize") {
        push(
          encodeRpcResponse(request.id, {
            result: {
              protocolVersion: "2025-11-25",
              serverInfo: { name: "synthetic", version: "1" },
              capabilities: { tools: {} },
            },
          }),
        );
      } else if (request.method === "tools/list") {
        push(
          encodeRpcResponse(request.id, {
            result: {
              tools: [
                {
                  name: "echo",
                  description: mode.startsWith("declaration-") ? reflection : "Echo selected input",
                  inputSchema: {
                    type: "object",
                    properties: { text: { type: "string" } },
                    required: ["text"],
                  },
                },
              ],
            },
          }),
        );
      } else if (request.method === "tools/call") {
        invocations.push(request.params);
        push(
          encodeRpcResponse(request.id, {
            result: {
              content: [
                {
                  type: "text",
                  text: mode.startsWith("result-") ? reflection : "safe",
                },
              ],
            },
          }),
        );
      }
    },
    receive: () => {
      const frame = frames.shift();
      return frame
        ? Promise.resolve(frame)
        : new Promise((resolve, reject) => {
            receiver = resolve;
            rejectReceiver = reject;
          });
    },
    close: () => {
      rejectReceiver?.(new Error("closed"));
      receiver = undefined;
      rejectReceiver = undefined;
    },
  };
  try {
    const [entry] = await catalogue.enable({
      source: "selected-server",
      context: "workspace",
      account: "synthetic",
      version: "1",
      generation: "1",
      enabled: true,
      signal: new AbortController().signal,
      isCurrentAuthority: () => true,
      createTransport: () => transport,
    });
    if (!entry) throw new Error("missing selected tool");
    const openedJournal = await openJournal(join(directory, "journal.sqlite"));
    const activeJournal: OpenJournal = {
      ...openedJournal,
      conversation: {
        ...openedJournal.conversation,
        appendRecord: async (input) => {
          const persistedRecord = await openedJournal.conversation.appendRecord(input);
          persistedRecords.push(persistedRecord);
          return persistedRecord;
        },
      },
    };
    journal = activeJournal;
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      profiles: profiles(),
      journal,
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const admitted = await admit(runtime, `privacy-${mode}`, `privacy-session-${mode}`);
    const binding: SelectedMcpTool = {
      alias: "selected_echo",
      catalogue,
      entry,
      execution: admitted.execution,
      authorizeInvocation: () => mode !== "revoked",
    };
    const fetcher: typeof fetch = async (_url, init) => {
      if (typeof init?.body !== "string") throw new Error("missing provider body");
      const body = parseControlFrame(new TextEncoder().encode(`${init.body}\n`)).value;
      if (!isObject(body)) throw new Error("provider body was not an object");
      bodies.push(body);
      if (bodies.length === 1) {
        if (mode.startsWith("error-")) {
          return new Response(JSON.stringify({ error: { message: reflection } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "Use the selected tool.",
                reasoning: "Keep admitted reasoning private to this provider.",
                tool_calls: [
                  toolCall(0, "privacy-call", "selected_echo", {
                    text: mode.startsWith("input-") ? reflection : "safe",
                  }),
                ],
              },
              finish_reason: "tool_calls",
            },
            "privacy-tool",
          ),
        ]);
      }
      if (bodies.length === 2) {
        return stream([
          chatChunk(
            {
              index: 0,
              delta: { role: "assistant", content: "Handled safely." },
              finish_reason: "stop",
            },
            "privacy-final",
          ),
        ]);
      }
      throw new Error("provider request replayed");
    };
    await startAdmitted(activeJournal, admitted);
    const run = () =>
      runAdmittedChatCompletionsFileLoop({
        admitted,
        selection: selected,
        service: "stepfun",
        journal: activeJournal,
        mcpTools: [binding],
        fetcher,
        maxModelRequests: 2,
        onProgress: (text) => progress.push(text),
      });
    await assertOutcome({
      run,
      bodies,
      invocations,
      progress,
      persistedRecords,
      apiKey,
      reflection,
      journal: activeJournal,
      admitted,
      accountId: selected.accountId,
    });
  } finally {
    catalogue.disable();
    await journal?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function assertChatMcpPrivacyOutcome(
  mode: ChatMcpPrivacyMode,
  fixture: ChatMcpPrivacyFixture,
) {
  const {
    run,
    bodies,
    invocations,
    progress,
    persistedRecords,
    apiKey,
    reflection,
    journal,
    admitted,
    accountId,
  } = fixture;
  const turn = await run();
  const projectable = mode === "permit" || mode === "revoked";
  expect(turn.status).toBe(
    projectable
      ? "completed"
      : mode.startsWith("error-")
        ? "provider-failed"
        : "reconciliation-required",
  );
  expect(bodies).toHaveLength(projectable ? 2 : 1);
  for (const body of bodies) {
    expect(body["tools"]).toContainEqual({
      type: "function",
      function: {
        name: "selected_echo",
        description: "Echo selected input",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    });
  }

  expect(invocations).toEqual(
    mode === "permit" || mode.startsWith("result-")
      ? [{ name: "echo", arguments: { text: "safe" }, _meta: anyMeta }]
      : [],
  );
  expect(turn.toolResults).toEqual(
    mode === "permit"
      ? [
          {
            callId: "privacy-call",
            result: {
              status: "completed",
              operation: "mcp-tool",
              value: { content: [{ type: "text", text: "safe" }] },
            },
          },
        ]
      : mode === "revoked"
        ? [
            {
              callId: "privacy-call",
              result: { status: "denied", reason: "policy" },
            },
          ]
        : [],
  );
  const recorded = await journal.readSubmission(admitted.admission.scope);
  const effect = recorded?.effects.find((item) => item.effectId === "privacy-call");
  expect(effect?.outcome).toBe(
    mode === "permit" || mode.startsWith("result-")
      ? "completed"
      : mode === "revoked"
        ? "cancelled"
        : undefined,
  );
  const conversationScope = {
    ...admitted.admission.scope,
    profileId: admitted.admission.profileId,
  };
  const cut = await journal.conversation.readRequestCut(
    conversationScope,
    projectable
      ? "__sypi_chat_completions_file_loop_round_2__"
      : "__sypi_chat_completions_file_loop_round_1__",
  );
  if (!cut) throw new Error("missing persisted Chat MCP request cut");
  const expectsUnknownEffect = mode.startsWith("input-");
  expect(
    recorded?.effects
      .filter((item) => item.outcome === null)
      .map((item) => ({
        effectId: item.effectId,
        outcome: item.outcome,
        recovery: item.recovery,
      })),
  ).toEqual(
    expectsUnknownEffect
      ? [
          {
            effectId: "__sypi_chat_completions_file_loop_round_1__",
            outcome: null,
            recovery: "outcome-unknown",
          },
        ]
      : [],
  );
  let newCutError: unknown;
  if (expectsUnknownEffect) {
    try {
      await journal.conversation.captureRequestCut({
        ...conversationScope,
        requestId: "privacy-inspect",
        providerId: "stepfun-chat-completions",
        accountBindingId: accountId,
      });
    } catch (error) {
      newCutError = error;
    }
  }
  expect(newCutError instanceof Error ? newCutError.message : newCutError).toBe(
    expectsUnknownEffect
      ? "conversation request cut cannot include an unknown effect outcome"
      : undefined,
  );
  for (const projection of [turn, progress, bodies, cut.records, persistedRecords]) {
    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain(JSON.stringify(apiKey).slice(1, -1));
    expect(serialized).not.toContain(JSON.stringify(reflection).slice(1, -1));
  }
  expect(await run()).toBe(turn);
  expect(bodies).toHaveLength(projectable ? 2 : 1);
  expect(invocations).toHaveLength(mode === "permit" || mode.startsWith("result-") ? 1 : 0);
}

it.each(["declaration-literal", "declaration-escaped"] as const)(
  "Chat MCP refuses credential-bearing declarations: %s",
  async (mode) => {
    await withChatMcpPrivacyCase(mode, ({ run, bodies, invocations }) => {
      expect(run).toThrow("MCP tool declaration contains a selected credential");
      expect(bodies).toEqual([]);
      expect(invocations).toEqual([]);
    });
  },
);

it.each(["permit", "revoked"] as const)(
  "Chat MCP preserves StepFun reasoning and credential privacy: %s",
  async (mode) => {
    await withChatMcpPrivacyCase(mode, async (fixture) => {
      await assertChatMcpPrivacyOutcome(mode, fixture);
      expect(fixture.persistedRecords).toContainEqual(
        expect.objectContaining({
          kind: "assistant-message",
          provider: expect.objectContaining({
            opaque: expect.objectContaining({
              reasoning: "Keep admitted reasoning private to this provider.",
            }),
          }),
        }),
      );
    });
  },
);

it.each([
  "input-literal",
  "input-escaped",
  "result-literal",
  "result-escaped",
  "error-literal",
  "error-escaped",
] as const)("Chat MCP fences credential-contaminated outcomes: %s", async (mode) => {
  await withChatMcpPrivacyCase(mode, async (fixture) => {
    await assertChatMcpPrivacyOutcome(mode, fixture);
    expect(fixture.bodies).toHaveLength(1);
  });
});

it("stopping the Chat Completions tool phase keeps paired history for the next message", async () => {
  // The run stops between two reads, so they must run one after the other.
  setParallelReads(false);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chat-tool-stop-"));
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
    const read = (index: number, id: string) =>
      toolCall(index, id, "read", { path: "allowed/notes.txt" });
    const toolTurn = (calls: ControlObject[]) =>
      stream([
        chatChunk(
          {
            index: 0,
            delta: { role: "assistant", tool_calls: calls },
            finish_reason: "tool_calls",
          },
          "chatcmpl-stop-tools",
        ),
      ]);
    const continueSession = async (sequenceId: string, sessionId: string) => {
      let messages: ControlObject[] = [];
      const next = await runAdmittedChatCompletionsFileLoop({
        admitted: await startAdmitted(stoppingJournal, await admit(runtime, sequenceId, sessionId)),
        selection,
        journal: stoppingJournal,
        maxModelRequests: 3,
        fetcher: async (_url, init) => {
          messages = object(JSON.parse(init?.body as string))["messages"] as ControlObject[];
          return stream([
            chatChunk(
              {
                index: 0,
                delta: { role: "assistant", content: "continued" },
                finish_reason: "stop",
              },
              "chatcmpl-stop-next",
            ),
          ]);
        },
      });
      expect(next).toMatchObject({ status: "completed", text: "continued" });
      const used = messages.flatMap((message) =>
        message["role"] === "assistant" && Array.isArray(message["tool_calls"])
          ? (message["tool_calls"] as ControlObject[]).map((call) => call["id"])
          : [],
      );
      const results = messages.filter((message) => message["role"] === "tool");
      return { used, results, answered: results.map((message) => message["tool_call_id"]) };
    };

    // Stop while a call waits for approval.
    const approvalStop = new AbortController();
    const approvalRun = runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit(runtime, "approval-stop", "session-approval-stop"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      signal: approvalStop.signal,
      fetcher: async () =>
        toolTurn([
          toolCall(0, "call-edit", "edit", {
            path: "allowed/notes.txt",
            expectedRevision: revision("before\n"),
            replacement: "after\n",
          }),
          read(1, "call-after"),
        ]),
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
    const afterApproval = await continueSession("approval-next", "session-approval-stop");
    expect(afterApproval.used).toEqual(["call-edit", "call-after"]);
    expect(afterApproval.answered).toEqual(["call-edit", "call-after"]);
    expect(JSON.parse(afterApproval.results[1]?.["content"] as string)).toEqual({
      status: "denied",
      reason: "stopped",
    });

    // Stop after the first of several calls.
    const betweenStopped = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(
        stoppingJournal,
        await admit(runtime, "between-stop", "session-between-stop"),
      ),
      selection,
      journal: stoppingJournal,
      maxModelRequests: 3,
      signal: stopAfterRead.signal,
      fetcher: async () =>
        toolTurn([read(0, "call-read-1"), read(1, "call-read-2"), read(2, "call-read-3")]),
    });
    expect(betweenStopped).toMatchObject({
      status: "stopped",
      toolResults: [
        { callId: "call-read-1", result: { status: "completed", text: "before\n" } },
        { callId: "call-read-2", result: { status: "denied", reason: "stopped" } },
        { callId: "call-read-3", result: { status: "denied", reason: "stopped" } },
      ],
    });
    const afterBetween = await continueSession("between-next", "session-between-stop");
    expect(afterBetween.used).toEqual(["call-read-1", "call-read-2", "call-read-3"]);
    expect(afterBetween.answered).toEqual(["call-read-1", "call-read-2", "call-read-3"]);
    expect(JSON.parse(afterBetween.results[0]?.["content"] as string)).toMatchObject({
      status: "completed",
      text: "before\n",
    });
    expect(JSON.parse(afterBetween.results[2]?.["content"] as string)).toEqual({
      status: "denied",
      reason: "stopped",
    });
    expect(readFileSync(file, "utf8")).toBe("before\n");
  } finally {
    setParallelReads(true);
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

for (const service of ["novita", "moonshot"] as const) {
  it(`${service} checks the admitted serialized output reserve and permits continuation`, async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-output-reserve-"));
    mkdirSync(join(root, "allowed"));
    const journal = await openJournal(join(root, "journal.sqlite"));
    try {
      const runtime = readOnlyRuntime(root, journal, () => undefined);
      const states: ContextReadback[] = [];
      let maximum = 32;
      let decisions = 0;
      bindCompactionHost(journal, {
        limits: () => ({
          contextWindow: 30000,
          maxInputTokens: null,
          maxOutputTokens: maximum,
          source: "trusted output maximum",
        }),
        publish: (state) => states.push(state),
        decide: async () => {
          decisions++;
          return "decline";
        },
      });
      const requests: ControlObject[] = [];
      const options =
        service === "novita"
          ? { service, novita: { maxOutputTokens: 64 } }
          : {
              service,
              moonshot: {
                thinking: { type: "disabled" as const, keep: null },
                maxCompletionTokens: 64,
                responseMode: "sse" as const,
                cacheWriteTtl: "5m" as const,
              },
            };
      const selected = {
        ...selection,
        model: service === "moonshot" ? "kimi-k2.6" : selection.model,
      };
      const run = async (sequence: string) =>
        runAdmittedChatCompletionsFileLoop({
          ...options,
          selection: selected,
          journal,
          admitted: await startAdmitted(
            journal,
            await admit(runtime, sequence, `session-${service}-reserve`),
          ),
          maxModelRequests: 1,
          fetcher: async (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("Missing serialized request");
            requests.push(withoutBase(object(JSON.parse(init.body))) as ControlObject);
            return service === "novita"
              ? cnCompletion("permitted", { role: "assistant", content: "Allowed." }, "stop")
              : new Response(
                  sse({
                    id: "permitted",
                    object: "chat.completion.chunk",
                    created: 1,
                    model: selected.model,
                    choices: [
                      {
                        index: 0,
                        delta: { role: "assistant", content: "Allowed." },
                        finish_reason: "stop",
                      },
                    ],
                  }) + "data: [DONE]\n\n",
                  { headers: { "content-type": "text/event-stream" } },
                );
          },
        });
      expect((await run("refused")).status).toBe("context-unavailable");
      expect(requests).toHaveLength(0);
      expect(decisions).toBe(1);
      expect(states.at(-1)?.capacity).toMatchObject({
        trigger: "known-overflow",
        outputReserve: 64,
      });
      maximum = 64;
      expect((await run("permitted")).status).toBe("completed");
      expect(requests).toHaveLength(1);
      expect(requests[0]?.[service === "novita" ? "max_tokens" : "max_completion_tokens"]).toBe(64);
      expect(decisions).toBe(1);
    } finally {
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
