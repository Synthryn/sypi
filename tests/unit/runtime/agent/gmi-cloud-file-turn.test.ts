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

it("GMI Cloud streaming tools preserve authority and native pairing", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gmi-cloud-turn-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  const before = "GMI fixture note\n";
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
    const admitted = await admit(runtime, "gmi-read-and-deny", "session-gmi-read-and-deny");
    const readCall = {
      id: "gmi-read-call",
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "allowed/notes.txt" }) },
    };
    const calls = [
      readCall,
      {
        id: "gmi-edit-call",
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
        return stream([
          chatChunk(
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "I will inspect the note.",
                tool_calls: calls.map((call, index) => ({ ...call, index })),
              },
              finish_reason: "tool_calls",
            },
            "gmi-tools",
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
            "gmi-text",
          ),
        ]);
      }
      throw new Error("private GMI provider request was unexpectedly replayed");
    };
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "gmi-cloud",
      journal,
      maxModelRequests: 2,
      fetcher,
    });

    if (turn.status !== "completed") throw new Error("GMI file turn did not complete");
    const turnText = turn.text;
    expect(turnText).toBe("The note was read; the edit was denied.");
    expect(turn.toolResults).toMatchObject([
      { callId: "gmi-read-call", result: { status: "completed", operation: "read", text: before } },
      { callId: "gmi-edit-call", result: { status: "denied", reason: "policy" } },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request["context_length_exceeded_behavior"])).toEqual([
      "error",
      "error",
    ]);
    expect(requests.every((request) => request["stream"] === true)).toBe(true);
    const replay = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      service: "gmi-cloud",
      journal,
      maxModelRequests: 2,
      fetcher,
    });
    expect(replay).toMatchObject({ status: "completed", text: turnText });
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(before);
    const messages = requests[1]?.["messages"];
    if (!Array.isArray(messages)) throw new Error("GMI continuation omitted native history");
    expect(record(messages[1])).toEqual({
      role: "assistant",
      content: "I will inspect the note.",
      tool_calls: calls,
    });
    expect(record(messages[2])).toMatchObject({ role: "tool", tool_call_id: "gmi-read-call" });
    expect(JSON.parse(record(messages[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: before,
    });
    expect(record(messages[3])).toMatchObject({ role: "tool", tool_call_id: "gmi-edit-call" });
    expect(JSON.parse(record(messages[3])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });
    const history = await journal.conversation.readRequestCut(
      { ...admitted.admission.scope, profileId: admitted.admission.profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "gmi-cloud-chat-completions",
      accountBindingId: selection.accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "gmi-cloud-chat-completions",
            accountBindingId: selection.accountId,
          },
        },
        { kind: "tool-result", effectId: "gmi-read-call" },
        { kind: "tool-result", effectId: "gmi-edit-call" },
      ],
    });

    const foreignAccount = await admit(runtime, "gmi-foreign-account", "session-gmi-read-and-deny");
    const beforeForeignCall = requests.length;
    const foreignAccountTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: foreignAccount,
      selection: { ...selection, accountId: "another-gmi-account" },
      service: "gmi-cloud",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignAccountTurn).toMatchObject({ status: "context-unavailable" });
    expect(requests).toHaveLength(beforeForeignCall);

    const foreignProvider = await admit(
      runtime,
      "gmi-foreign-provider",
      "session-gmi-read-and-deny",
    );
    const foreignProviderTurn = await runAdmittedChatCompletionsFileLoop({
      admitted: foreignProvider,
      selection,
      service: "openai",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
    expect(foreignProviderTurn).toMatchObject({ status: "context-unavailable" });
    expect(requests).toHaveLength(beforeForeignCall);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
