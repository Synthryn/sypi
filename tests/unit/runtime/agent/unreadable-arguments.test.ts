import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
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
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { runAdmittedBedrockConverseFileLoop } from "../../../../packages/runtime/src/agent/bedrock-file-turn.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { eventFrame } from "../../../helpers/aws-event-stream.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";

const execution: ExecutionIdentity = {
  profileId: "profile-unreadable",
  runId: "run-unreadable",
  generation: "generation-unreadable",
  configRevision: "revision-unreadable",
};
const trusted = {
  identity: {
    runtimeId: "runtime-unreadable",
    historyId: "history-unreadable",
    sessionId: "session-unreadable",
  },
  clientId: "client-unreadable",
  execution,
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};
const selection = { accountId: "account", apiKey: "private-unreadable-key", model: "model" };
/** A reply cut off inside its arguments, the way a model leaves them. */
const broken = '{"path":"cut-off-fragment';

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Unreadable arguments",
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

function sse(events: readonly ControlObject[], done = ""): Response {
  const text = events
    .map((event) => {
      const type = event["type"];
      return `${typeof type === "string" ? `event: ${type}\n` : ""}data: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
  return new Response(text + done, { headers: { "content-type": "text/event-stream" } });
}

function chatReply(delta: ControlObject, finish: string): Response {
  const choice = { index: 0, delta, finish_reason: finish };
  const chunk = { id: "chat", object: "chat.completion.chunk", created: 1, model: "model" };
  return sse([{ ...chunk, choices: [choice] }], "data: [DONE]\n\n");
}

function responsesReply(id: string, item: ControlObject): Response {
  const at = { response_id: id, output_index: 0 };
  const args = item["arguments"];
  return sse([
    { type: "response.output_item.added", ...at, item },
    ...(args === undefined
      ? []
      : [
          {
            type: "response.function_call_arguments.done",
            ...at,
            item_id: item["id"] ?? null,
            arguments: args,
          },
        ]),
    { type: "response.output_item.done", ...at, item },
    {
      type: "response.completed",
      response_id: id,
      response: { id, status: "completed", output: [item] },
    },
  ]);
}

function messagesReply(block: ControlObject, delta: ControlObject, stop: string): Response {
  return sse([
    {
      type: "message_start",
      message: { type: "message", id: "message", model: "model", role: "assistant", content: [] },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null } },
    { type: "message_stop" },
  ]);
}

function bedrockReply(frames: readonly Uint8Array[], stopReason: string): Response {
  const all = [
    eventFrame("messageStart", { role: "assistant" }),
    ...frames,
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("messageStop", { stopReason }),
  ];
  return new Response(Buffer.concat(all), {
    headers: { "content-type": "application/vnd.amazon.eventstream" },
  });
}

const dialects = [
  {
    dialect: "Chat Completions",
    run: runAdmittedChatCompletionsFileLoop,
    call: () =>
      chatReply(
        {
          tool_calls: [
            {
              index: 0,
              id: "broken-call",
              type: "function",
              function: { name: "read", arguments: broken },
            },
          ],
        },
        "tool_calls",
      ),
    answer: () => chatReply({ content: "Done." }, "stop"),
  },
  {
    dialect: "Responses",
    run: runAdmittedResponsesFileLoop,
    call: () =>
      responsesReply("response-1", {
        id: "item-1",
        type: "function_call",
        call_id: "broken-call",
        name: "read",
        arguments: broken,
      }),
    answer: () =>
      responsesReply("response-2", {
        id: "item-2",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "Done." }],
      }),
  },
  {
    dialect: "Messages",
    run: runAdmittedMessagesFileLoop,
    call: () =>
      messagesReply(
        { type: "tool_use", id: "broken-call", name: "read", input: {} },
        { type: "input_json_delta", partial_json: broken },
        "tool_use",
      ),
    answer: () =>
      messagesReply({ type: "text", text: "" }, { type: "text_delta", text: "Done." }, "end_turn"),
  },
  {
    dialect: "Bedrock Converse",
    run: runAdmittedBedrockConverseFileLoop,
    call: () =>
      bedrockReply(
        [
          eventFrame("contentBlockStart", {
            contentBlockIndex: 0,
            start: { toolUse: { toolUseId: "broken-call", name: "read" } },
          }),
          eventFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { toolUse: { input: broken } },
          }),
        ],
        "tool_use",
      ),
    answer: () =>
      bedrockReply(
        [eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Done." } })],
        "end_turn",
      ),
  },
] as const;

it.each(dialects)(
  "$dialect answers a call whose arguments are not JSON and lets the model finish",
  async ({ run, call, answer }) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unreadable-"));
    const workspace = join(temporary, "workspace");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "notes.txt"), "note\n");
    const journal = await openJournal(join(temporary, "journal.sqlite"));
    try {
      const runtime = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        policy: { grants: [{ id: "read", directory: ".", operations: ["read"] }] },
        owner: {
          requestEdit: async () => undefined,
          requestWrite: async () => undefined,
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
        profiles: profiles(),
        journal,
      });
      const { admitted } = await createClientSubmitHandler({ runtime, trusted })(
        encodeRpcRequest("client.session.submit", "unreadable", {
          sequenceId: "unreadable",
          payload: { text: "Read the note." },
          selectionRevision: issueClientSelectionToken(trusted),
        }),
      );
      if (!admitted) throw new Error("the submission was not admitted");
      const bodies: string[] = [];
      const turn = await run({
        admitted: await startAdmitted(journal, admitted),
        selection: { ...selection, region: "us-east-1" },
        journal,
        maxModelRequests: 3,
        maxOutputTokens: 64,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("request body was not text");
          bodies.push(init.body);
          return bodies.length === 1 ? call() : answer();
        },
      });
      expect(turn).toMatchObject({ status: "completed" });
      expect(turn.toolResults).toMatchObject([
        { callId: "broken-call", result: { status: "denied", reason: "policy" } },
      ]);
      // The second request pairs the call with its answer and carries none of the broken text.
      expect(bodies).toHaveLength(2);
      expect(bodies[1]?.split("broken-call")).toHaveLength(3);
      expect(bodies[1]).toContain("not valid JSON");
      expect(bodies[1]).not.toContain("cut-off-fragment");
    } finally {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
