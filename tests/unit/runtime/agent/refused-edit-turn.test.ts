import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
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
import { setRunEditFormat } from "../../../../packages/runtime/src/tools/edit-formats/index.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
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

const revisionOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const source = "let sum = 0;\nsum += 1;\nsum += 1;\n";
const block = (search: string, replace: string) =>
  `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;

// The cases of the lab's scripts.json: each is refused before any effect.
it.each([
  {
    name: "no block",
    replacement: "x",
    says: "no SEARCH/REPLACE blocks found",
    card: "no SEARCH/REPLACE blocks found",
  },
  {
    name: "no change",
    replacement: block("let sum = 0;", "let sum = 0;"),
    says: "no change",
    card: "no change",
  },
  {
    name: "found twice",
    replacement: block("sum += 1;", "sum += 2;"),
    says: '"status":"rejected"',
    card: "",
  },
  {
    name: "file changed",
    replacement: block("let sum = 0;", "let n = 0;"),
    says: '"status":"stale"',
    card: "The file changed since it was read, so this was not done.",
  },
])("a refused edit ($name) goes back to the model and the turn goes on", async (refused) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-refused-edit-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, source);
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => ({ approvalId: "approved" }),
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "edit", directory: "allowed", operations: ["read", "edit"] }] },
      owner,
      profiles: profiles(),
      journal,
    });
    const admitted = await admit(runtime, "refused-edit", "refused-session");
    setRunEditFormat(admitted.execution.runId, "replace", false);
    const runTools = new RunTools({ todos: new TodoStore(join(temporary, "todos")) });
    configureRunTools(journal, runTools);
    runTools.bind(
      admitted.admission.scope,
      () => {},
      () => {},
    );
    const sent: string[] = [];
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted: await startAdmitted(journal, admitted),
      selection,
      journal,
      maxModelRequests: 3,
      fetcher: async (_url, init) => {
        sent.push(typeof init?.body === "string" ? init.body : "");
        if (sent.length === 1 && refused.name === "file changed")
          writeFileSync(file, `${source}\n`);
        const delta: ControlObject =
          sent.length === 1
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: "edit-call",
                    type: "function",
                    function: {
                      name: "edit",
                      arguments: JSON.stringify({
                        path: "allowed/notes.txt",
                        expectedRevision: revisionOf(source),
                        replacement: refused.replacement,
                      }),
                    },
                  },
                ],
              }
            : { content: "Finished." };
        return stream({
          id: "response",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason: sent.length === 1 ? "tool_calls" : "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        });
      },
    });
    expect(turn).toMatchObject({ status: "completed", text: "Finished." });
    const next = JSON.parse(sent[1] ?? "{}") as { messages: { role: string; content: string }[] };
    expect(next.messages.find((message) => message.role === "tool")?.content).toContain(
      refused.says,
    );
    // The person sees the refusal and its reason, not a "cancelled" they never asked for.
    expect(runTools.refusedCalls(admitted.admission.scope.submissionId)).toEqual([
      expect.objectContaining({
        callId: "edit-call",
        headline: "Refused",
        message: expect.stringContaining(refused.card),
      }),
    ]);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
