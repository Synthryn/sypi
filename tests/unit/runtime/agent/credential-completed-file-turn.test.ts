import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { type ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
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

const identity = { runtimeId: "runtime-chat", historyId: "history-chat" };
const execution: ExecutionIdentity = {
  profileId: "profile-chat",
  runId: "run-chat",
  generation: "generation-chat",
  configRevision: "revision-chat",
};
const selection = {
  accountId: "chat-account-31",
  apiKey: 'synthetic-"selected\\key',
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
function stream(payload: ControlObject): Response {
  return new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

async function completedTurn(reflected: boolean) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-credential-completion-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, "Safe note.\n");
  let journal: OpenJournal | undefined;
  try {
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    const persistedRecords: Awaited<ReturnType<OpenJournal["conversation"]["appendRecord"]>>[] = [];
    journal = {
      ...openedJournal,
      conversation: {
        ...openedJournal.conversation,
        appendRecord: async (input) => {
          const record = await openedJournal.conversation.appendRecord(input);
          persistedRecords.push(record);
          return record;
        },
      },
    };
    let effects = 0;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => {
        effects++;
        return undefined;
      },
      requestWrite: async () => {
        effects++;
        return undefined;
      },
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
    const admitted = await admit(runtime, "credential-completion", "credential-session");
    let sends = 0;
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      journal,
      maxModelRequests: 2,
      fetcher: async () => {
        sends++;
        const delta: ControlObject =
          sends === 1
            ? {
                content: "Read the note.",
                tool_calls: [
                  {
                    index: 0,
                    id: "read-call",
                    type: "function",
                    function: {
                      name: "read",
                      arguments: JSON.stringify({
                        path: reflected ? selection.apiKey : "allowed/notes.txt",
                      }),
                    },
                  },
                ],
              }
            : { content: "Finished safely." };
        return stream({
          id: "response",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason: sends === 1 ? "tool_calls" : "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        });
      },
    });
    const cutResult = reflected
      ? await journal.conversation
          .captureRequestCut({
            ...admitted.admission.scope,
            profileId: admitted.admission.profileId,
            requestId: "credential-refusal-inspection",
            providerId: "openai-chat-completions",
            accountBindingId: selection.accountId,
          })
          .then(
            (cut) => ({ status: "captured" as const, cut }),
            (error: unknown) => ({ status: "refused" as const, error }),
          )
      : undefined;
    const history = reflected
      ? undefined
      : await journal.conversation.readRequestCut(
          { ...admitted.admission.scope, profileId: admitted.admission.profileId },
          "__sypi_chat_completions_file_loop_round_2__",
        );
    return {
      turn,
      sends,
      effects,
      bytes: readFileSync(file, "utf8"),
      history,
      cutResult,
      persistedRecords,
    };
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

it("Admitted completed tools refuse reflected credentials without effects or history append", async () => {
  const { turn, sends, effects, bytes, cutResult, persistedRecords } = await completedTurn(true);
  expect(effects).toBe(0);
  expect(bytes).toBe("Safe note.\n");
  const serialized = JSON.stringify(turn.responses);
  expect(serialized).not.toContain(JSON.stringify(selection.apiKey).slice(1, -1));
  expect(serialized).not.toContain(
    JSON.stringify(JSON.stringify(selection.apiKey).slice(1, -1)).slice(1, -1),
  );
  expect(sends).toBe(1);
  expect(turn.toolResults).toEqual([]);
  expect(turn.responses).toMatchObject([{ status: "unknown", events: [], toolCalls: [] }]);
  expect(cutResult).toMatchObject({
    status: "refused",
    error: {
      name: "JournalConflictError",
      message: "conversation request cut cannot include an unknown effect outcome",
    },
  });
  expect(persistedRecords).toMatchObject([{ kind: "user-message" }]);
  expect(persistedRecords).toHaveLength(1);
});

it("Admitted completed tools permit benign completion and coherent history", async () => {
  const { turn, sends, effects, bytes, history } = await completedTurn(false);
  expect(effects).toBe(0);
  expect(bytes).toBe("Safe note.\n");
  const serialized = JSON.stringify(turn.responses);
  expect(serialized).not.toContain(JSON.stringify(selection.apiKey).slice(1, -1));
  expect(serialized).not.toContain(
    JSON.stringify(JSON.stringify(selection.apiKey).slice(1, -1)).slice(1, -1),
  );
  expect(sends).toBe(2);
  expect(turn).toMatchObject({
    status: "completed",
    text: "Finished safely.",
    toolResults: [{ callId: "read-call", result: { status: "completed", text: "Safe note.\n" } }],
  });
  expect(history?.records).toMatchObject([
    { kind: "user-message" },
    { kind: "assistant-message" },
    { kind: "tool-result", effectId: "read-call" },
  ]);
});
