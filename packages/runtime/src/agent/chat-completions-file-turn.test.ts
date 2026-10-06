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
import { createClientSubmitHandler } from "../sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { openJournal, type OpenJournal } from "../storage/journal.ts";
import type { ManagedFileOwnerPort } from "../tools/managed-files.ts";
import type { CommandToolExecutor, CommandToolResult } from "./file-turn-core.ts";
import { runAdmittedChatCompletionsFileLoop } from "./chat-completions-file-turn.ts";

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

function submitFrame(sequenceId: string, text: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    execution: { ...execution },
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
  })(submitFrame(sequenceId, "Read the note and check the requested commands."));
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

function record(value: ControlValue | undefined): Record<string, unknown> {
  return object(value);
}

it("chat completions keeps admitted file and command history", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-chat-file-turn-"));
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
    if (!activeJournal) throw new Error("test journal was not opened");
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
      requestBodies.push(object(JSON.parse(init.body)));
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
      admitted,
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
    expect(record(continuation?.[1])).toEqual({
      role: "assistant",
      content: null,
      tool_calls: calls.map((call) => ({
        id: call["id"],
        type: "function",
        function: call["function"],
      })),
    });
    expect(record(continuation?.[2])).toMatchObject({ role: "tool", tool_call_id: "call-read" });
    expect(JSON.parse(record(continuation?.[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(JSON.parse(record(continuation?.[3])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "command",
      stdout: "injected command output",
    });
    expect(JSON.parse(record(continuation?.[4])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    expect(JSON.parse(record(continuation?.[5])["content"] as string)).toEqual({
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
      admitted: partialAdmission,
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
      admitted: oversizedAdmission,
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
    expect(oversized).toMatchObject({ status: "invalid-tool-batch", reason: "malformed-call" });
    expect(oversized.toolResults).toEqual([]);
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
      admitted: mediaAdmission,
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
      admitted: textAfterMediaAdmission,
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
