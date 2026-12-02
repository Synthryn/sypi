import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { type FileTurnToolResult } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { prepareFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { runAdmittedBedrockConverseFileLoop } from "../../../../packages/runtime/src/agent/bedrock-file-turn.ts";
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

function syntheticResponse(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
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

function syntheticMessagesResponse(
  responseId: string,
  content: readonly ControlObject[],
): Response {
  const hasToolUse = content.some((block) => block["type"] === "tool_use");
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: responseId,
        model: "messages-model",
        role: "assistant",
        content: [],
        usage: { input_tokens: 13 },
      },
    },
    ...content.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: hasToolUse ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 9 },
    },
    { type: "message_stop" },
  ];
  const body = events
    .map((value) => {
      const type = value["type"];
      if (typeof type !== "string") throw new Error("synthetic event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function stringHeader(name: string, value: string): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = nameBytes.length;
  bytes.set(nameBytes, 1);
  bytes[1 + nameBytes.length] = 7;
  view.setUint16(2 + nameBytes.length, valueBytes.length, false);
  bytes.set(valueBytes, 4 + nameBytes.length);
  return bytes;
}

function eventFrame(type: string, value: ControlObject): Uint8Array {
  const headers = [
    stringHeader(":message-type", "event"),
    stringHeader(":event-type", type),
    stringHeader(":content-type", "application/json"),
  ];
  const headerLength = headers.reduce((length, header) => length + header.length, 0);
  const headerBytes = new Uint8Array(headerLength);
  let headerOffset = 0;
  for (const header of headers) {
    headerBytes.set(header, headerOffset);
    headerOffset += header.length;
  }
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const frame = new Uint8Array(16 + headerLength + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerLength, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerLength);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}

function joinFrames(frames: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(frames.reduce((length, frame) => length + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    bytes.set(frame, offset);
    offset += frame.length;
  }
  return bytes;
}

function response(frames: readonly Uint8Array[]): Response {
  const bytes = joinFrames(frames);
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const next = bytes.slice(offset, offset + 9);
        offset += next.length;
        controller.enqueue(next);
      },
    }),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
}

function toolCall(id: string, name: string, input: ControlObject): Uint8Array[] {
  const inputJson = JSON.stringify(input);
  if (inputJson === undefined) throw new Error("synthetic Bedrock tool input was not JSON");
  const split = Math.floor(inputJson.length / 2);
  return [
    eventFrame("messageStart", { role: "assistant" }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: id, name } },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 0,
      delta: { toolUse: { input: inputJson.slice(0, split) } },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 0,
      delta: { toolUse: { input: inputJson.slice(split) } },
    }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("messageStop", { stopReason: "tool_use" }),
    eventFrame("metadata", { usage: { inputTokens: 17, outputTokens: 5, totalTokens: 22 } }),
  ];
}

function sse(events: readonly ControlObject[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected wire object");
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("expected wire list");
  return value;
}

async function nativeReadJourney(
  skillResource = false,
): Promise<Record<string, FileTurnToolResult["result"]>> {
  const outcomes: Record<string, FileTurnToolResult["result"]> = {};
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-native-range-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const prefix = Buffer.alloc(70_000, 97);
  const window = Buffer.from("🦊/λ", "utf8");
  writeFileSync(join(workspace, "large.txt"), Buffer.concat([prefix, window]));
  writeFileSync(join(workspace, "small.txt"), "whole control");
  if (skillResource) {
    mkdirSync(join(workspace, "reader"));
    writeFileSync(
      join(workspace, "reader", "SKILL.md"),
      "---\nname: reader\ndescription: Read notes\n---\nCaptured instructions",
    );
    writeFileSync(join(workspace, "reader", "notes.txt"), "SCRIPTMUSTNOTEXEC [link](other.txt)");
  }
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      ...(skillResource ? { selectedSkillIds: ["reader"] } : {}),
      profiles: profiles(),
      journal,
      originalsDirectory: join(temporary, "originals"),
      policy: { grants: [{ id: "read", directory: ".", operations: ["read"] }] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const range = { offset: prefix.length, length: window.length };
    const args = skillResource
      ? { skillId: "reader", path: "notes.txt" }
      : { path: "large.txt", range };
    const toolName = skillResource ? "read_skill_resource" : "read";
    for (const provider of ["responses", "chat", "messages", "generate", "bedrock"] as const) {
      const admission = await runtime.submit({
        scope: {
          identity: { ...identity, sessionId: provider },
          clientId: provider,
          submissionId: provider,
        },
        profileId: execution.profileId,
        message: { text: "read the granted byte window" },
      });
      if (admission.status !== "admitted") throw new Error("range run was not admitted");
      const requests: Record<string, unknown>[] = [];
      const fetcher: typeof fetch = async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("missing native body");
        requests.push(object(JSON.parse(init.body)));
        const first = requests.length === 1;
        if (provider === "responses")
          return syntheticResponse(
            `response-${requests.length}`,
            first
              ? [
                  {
                    id: "range-item",
                    type: "function_call",
                    call_id: "range-call",
                    name: toolName,
                    arguments: JSON.stringify(args),
                  },
                ]
              : [
                  {
                    id: "final-item",
                    type: "message",
                    role: "assistant",
                    status: "completed",
                    content: [{ type: "output_text", text: "done" }],
                  },
                ],
          );
        if (provider === "messages")
          return syntheticMessagesResponse(
            `message-${requests.length}`,
            first
              ? [{ type: "tool_use", id: "range-call", name: toolName, input: args }]
              : [{ type: "text", text: "done" }],
          );
        if (provider === "generate")
          return sse([
            {
              candidates: [
                {
                  index: 0,
                  content: {
                    role: "model",
                    parts: first
                      ? [{ functionCall: { id: "range-call", name: toolName, args } }]
                      : [{ text: "done" }],
                  },
                  finishReason: "STOP",
                },
              ],
            },
          ]);
        if (provider === "bedrock")
          return first
            ? response(toolCall("range-call", toolName, args))
            : response([
                eventFrame("messageStart", { role: "assistant" }),
                eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "done" } }),
                eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
                eventFrame("messageStop", { stopReason: "end_turn" }),
                eventFrame("metadata", {
                  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                }),
              ]);
        const chunk = {
          id: `chat-${requests.length}`,
          object: "chat.completion.chunk",
          created: 1_800_000_000,
          model: "synthetic-model",
          choices: [
            {
              index: 0,
              delta: first
                ? {
                    tool_calls: [
                      {
                        index: 0,
                        id: "range-call",
                        type: "function",
                        function: { name: toolName, arguments: JSON.stringify(args) },
                      },
                    ],
                  }
                : { role: "assistant", content: "done" },
              finish_reason: first ? "tool_calls" : "stop",
            },
          ],
        };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      };
      const common = {
        admitted: admission,
        journal,
        maxModelRequests: 2,
        maxOutputTokens: 48,
        fetcher,
      };
      const selection = {
        accountId: `range-${provider}`,
        apiKey: "synthetic-key",
        model: "synthetic-model",
      };
      const turn =
        provider === "responses"
          ? await runAdmittedResponsesFileLoop({ ...common, selection })
          : provider === "chat"
            ? await runAdmittedChatCompletionsFileLoop({ ...common, selection })
            : provider === "messages"
              ? await runAdmittedMessagesFileLoop({ ...common, selection })
              : provider === "generate"
                ? await runAdmittedGenerateContentFileLoop({ ...common, selection })
                : await runAdmittedBedrockConverseFileLoop({
                    ...common,
                    selection: {
                      ...selection,
                      region: "us-east-1",
                      model: "amazon.nova-lite-v1:0",
                    },
                  });
      expect(turn).toMatchObject({ status: "completed", text: "done" });
      expect(turn.toolResults).toHaveLength(1);
      const revisionMatcher = expect.stringMatching(/^sha256:/);
      const expectedResult = skillResource
        ? {
            status: "completed",
            operation: "read",
            text: "SCRIPTMUSTNOTEXEC [link](other.txt)",
            revision: revisionMatcher,
            skillResource: {
              skillId: "reader",
              sourceFile: join(workspace, "reader", "SKILL.md"),
              resourcePath: "notes.txt",
            },
          }
        : {
            status: "completed",
            operation: "read-range",
            offset: range.offset,
            requestedBytes: range.length,
            bytesRead: range.length,
            eof: true,
            encoding: "utf-8",
            text: "🦊/λ",
          };
      expect(turn.toolResults[0]?.result).toEqual(expectedResult);
      const firstResult = turn.toolResults[0];
      if (!firstResult) throw new Error("native read result unavailable");
      outcomes[provider] = firstResult.result;
      expect(requests).toHaveLength(2);
      const request = requests[0];
      if (request === undefined) throw new Error("native range request was not captured");
      let definition: Record<string, unknown>;
      let schema: Record<string, unknown>;
      if (provider === "bedrock") {
        definition = object(
          object(list(object(request["toolConfig"])["tools"])[skillResource ? 1 : 0])["toolSpec"],
        );
        schema = object(object(definition["inputSchema"])["json"]);
      } else if (provider === "generate") {
        definition = object(
          list(object(list(request["tools"])[0])["functionDeclarations"])[skillResource ? 1 : 0],
        );
        schema = object(definition["parametersJsonSchema"]);
      } else {
        definition = object(list(request["tools"])[skillResource ? 1 : 0]);
        if (provider === "chat") definition = object(definition["function"]);
        schema = object(definition[provider === "messages" ? "input_schema" : "parameters"]);
      }
      expect(definition["name"]).toBe(toolName);
      expect(definition["strict"]).toBe(
        provider === "responses" || provider === "chat" ? true : undefined,
      );
      // Strict dialects list every property, so the optional intent is required-but-nullable there.
      const strictDialect = provider === "responses" || provider === "chat";
      expect(schema["required"]).toEqual([
        ...(skillResource ? ["skillId", "path"] : ["path", "range"]),
        ...(strictDialect ? ["intent"] : []),
      ]);
      expect(object(schema["properties"])["intent"]).toMatchObject({ type: ["string", "null"] });
      const expectedProperties = skillResource
        ? { skillId: { type: "string", minLength: 1 }, path: { type: "string", minLength: 1 } }
        : {
            path: { type: "string", minLength: 1 },
            range: {
              type: ["object", "null"],
              required: ["offset", "length"],
              additionalProperties: false,
            },
          };
      expect(schema["properties"]).toMatchObject(expectedProperties);
      expect(JSON.stringify(requests[1])).toContain(skillResource ? "SCRIPTMUSTNOTEXEC" : "🦊/λ");
      expect(JSON.stringify(requests[1])).toContain(skillResource ? "sourceFile" : "read-range");
      const advertised = JSON.stringify(requests[0]).includes("read_skill_resource");
      expect(advertised).toBe(skillResource);
    }
    const controlAdmission = await runtime.submit({
      scope: {
        identity: { ...identity, sessionId: "control" },
        clientId: "control",
        submissionId: "control",
      },
      profileId: execution.profileId,
      message: { text: "whole-read control" },
    });
    if (controlAdmission.status !== "admitted") throw new Error("control not admitted");
    for (const argumentsValue of [{ path: "small.txt" }, { path: "small.txt", range: null }]) {
      const parsed = prepareFileToolBatch([
        {
          itemId: "control",
          callId: "control",
          name: "read",
          arguments: JSON.stringify(argumentsValue),
        },
      ]);
      expect(parsed).toMatchObject({
        status: "valid",
        calls: [{ kind: "read", path: "small.txt" }],
      });
      if (parsed.status !== "valid") throw new Error("whole-read parser control failed");
      expect(parsed.calls[0]).not.toHaveProperty("range");
    }
    for (const rangeValue of [
      false,
      {},
      { offset: 0, length: 0 },
      { offset: 0, length: 65_537 },
      { offset: 0, length: 1, extra: true },
    ]) {
      expect(
        prepareFileToolBatch([
          {
            itemId: "invalid",
            callId: "invalid",
            name: "read",
            arguments: JSON.stringify({ path: "small.txt", range: rangeValue }),
          },
        ]),
      ).toEqual({ status: "invalid", reason: "malformed-call" });
    }
    await expect(
      controlAdmission.tools.read({ callId: "whole-control", path: "small.txt" }),
    ).resolves.toMatchObject({
      status: "completed",
      operation: "read",
      text: "whole control",
      revision: expect.stringMatching(/^sha256:/),
    });
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
  return outcomes;
}

it("native read declarations route bounded range arguments", async () => {
  const outcomes = await nativeReadJourney();
  const expected = {
    status: "completed",
    operation: "read-range",
    encoding: "utf-8",
    text: "🦊/λ",
    eof: true,
    bytesRead: Buffer.byteLength("🦊/λ"),
  };
  expect(outcomes).toMatchObject({
    responses: expected,
    chat: expected,
    messages: expected,
    generate: expected,
    bedrock: expected,
  });
});
it("native Skill resource requests preserve selected source and authority", async () => {
  const outcomes = await nativeReadJourney(true);
  const expected = {
    status: "completed",
    operation: "read",
    text: "SCRIPTMUSTNOTEXEC [link](other.txt)",
    skillResource: { skillId: "reader", resourcePath: "notes.txt" },
  };
  expect(outcomes).toMatchObject({
    responses: expected,
    chat: expected,
    messages: expected,
    generate: expected,
    bedrock: expected,
  });
});
