import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../../../../packages/runtime/src/context/tool-descriptions.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
  type ClientSubmitResult,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  openJournal,
  type Journal,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
} from "../../../../packages/runtime/src/sessions/client-turn-peer.ts";
import {
  COMMAND_BACKGROUND_PROPERTY,
  COMMAND_INTERACTIVE_PROPERTY,
  withSessionTools,
} from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { COMMAND_TIMEOUT_PROPERTY } from "../../../../packages/runtime/src/agent/session-tool-definitions.ts";
import { type CommandToolExecutor } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";

const execution = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
// Custom wording is captured verbatim; built-in prose may evolve without changing
// the model-facing tool identity, schema, or authority.
const defaultDescription = expect.stringMatching(/\S/u);
const readSchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    range: {
      type: ["object", "null"],
      description: defaultDescription,
      properties: {
        offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        length: { type: "integer", minimum: 1, maximum: 65_536 },
      },
      required: ["offset", "length"],
      additionalProperties: false,
    },
  },
  required: ["path", "range"],
  additionalProperties: false,
};
const writeSchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    mode: { type: "string", enum: ["create", "replace"] },
    expectedRevision: {
      type: "string",
      description: defaultDescription,
      pattern: "^(target-absent|sha256:[0-9a-f]{64})$",
    },
    content: { type: "string", maxLength: 65_536 },
  },
  required: ["path", "mode", "expectedRevision", "content"],
  additionalProperties: false,
};
const searchSchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    query: {
      type: "string",
      description: defaultDescription,
      minLength: 1,
      maxLength: 4_096,
    },
    range: {
      type: "object",
      properties: {
        offset: { type: "integer", minimum: 0 },
        length: { type: "integer", minimum: 0, maximum: 65_536 },
      },
      required: ["offset", "length"],
      additionalProperties: false,
    },
    maxResults: { type: "integer", minimum: 1, maximum: 1_000 },
  },
  required: ["path", "query", "range", "maxResults"],
  additionalProperties: false,
};
const workspaceSearchSchema = {
  type: "object",
  properties: {
    query: { type: "string", minLength: 1, maxLength: 4096 },
    excludes: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 1024 },
      maxItems: 100,
    },
    maxFiles: { type: "integer", minimum: 1, maximum: 1000 },
    maxBytes: { type: "integer", minimum: 1, maximum: 8388608 },
    maxResults: { type: "integer", minimum: 1, maximum: 1000 },
    regex: { type: ["boolean", "null"] },
    caseInsensitive: { type: ["boolean", "null"] },
    contextBefore: { type: ["integer", "null"], minimum: 0, maximum: 20 },
    contextAfter: { type: ["integer", "null"], minimum: 0, maximum: 20 },
    gitignore: { type: ["boolean", "null"] },
    offset: { type: ["integer", "null"], minimum: 0, maximum: 10_000 },
  },
  required: [
    "query",
    "excludes",
    "maxFiles",
    "maxBytes",
    "maxResults",
    "regex",
    "caseInsensitive",
    "contextBefore",
    "contextAfter",
    "gitignore",
    "offset",
  ],
  additionalProperties: false,
};
const globSchema = {
  type: "object",
  properties: {
    pattern: { type: "string", minLength: 1, maxLength: 1024 },
    hidden: { type: ["boolean", "null"] },
    gitignore: { type: ["boolean", "null"] },
    limit: { type: ["integer", "null"], minimum: 1, maximum: 1000 },
  },
  required: ["pattern", "hidden", "gitignore", "limit"],
  additionalProperties: false,
};
const commandSchema = {
  type: "object",
  properties: {
    executable: { type: "string", minLength: 1 },
    argv: { type: "array", items: { type: "string" }, maxItems: 256 },
    cwd: { type: "string", minLength: 1 },
    why: { type: "string", maxLength: 4_096 },
    background: COMMAND_BACKGROUND_PROPERTY,
    interactive: COMMAND_INTERACTIVE_PROPERTY,
    timeoutSeconds: COMMAND_TIMEOUT_PROPERTY,
  },
  required: ["executable", "argv", "cwd", "why"],
  additionalProperties: false,
};
const editSchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    expectedRevision: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
    replacement: { type: "string" },
  },
  required: ["path", "expectedRevision", "replacement"],
  additionalProperties: false,
};

type Provider = "responses" | "messages" | "generate-content" | "chat-completions";
type Selection = { readonly accountId: string; readonly apiKey: string; readonly model: string };

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-a",
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  const schemas: SectionSchemas = {
    authReferences: { kind: "object", fields: {} },
    appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
    permissionRequests: { kind: "object", fields: {} },
    pluginConfiguration: { kind: "namespaces" },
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

function responsesFrame(responseId: string, output: readonly ControlObject[]): Response {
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
    response: { id: responseId, status: "completed", output },
  });
  return eventStream(events);
}

function messagesFrame(responseId: string, content: readonly ControlObject[]): Response {
  const hasToolUse = content.some((block) => block["type"] === "tool_use");
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: responseId,
        model: "synthetic-model",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    ...content.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: hasToolUse ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return eventStream(events);
}

function eventStream(events: readonly ControlObject[]): Response {
  const body = events
    .map((event) => {
      const type = event["type"];
      if (typeof type !== "string") throw new Error("synthetic provider event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function generateContentFrame(parts: readonly ControlObject[]): Response {
  const event = {
    candidates: [{ index: 0, content: { role: "model", parts }, finishReason: "STOP" }],
  };
  return new Response(`data: ${JSON.stringify(event)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function chatCompletionsFrame(text: string): Response {
  const event = {
    id: "chat-completions-description",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "synthetic-model",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }],
  };
  return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Every built-in tool also carries the optional intent argument, and todo is always offered.
function toolName(tool: unknown): unknown {
  const entry = tool as {
    name?: unknown;
    function?: { name?: unknown };
    toolSpec?: { name?: unknown };
  };
  return entry.name ?? entry.function?.name ?? entry.toolSpec?.name;
}

function expectedToolDefinitions(
  provider: Provider,
  descriptions: FileToolDescriptions,
  enabled: { readonly write?: boolean; readonly command?: boolean } = {},
): readonly Record<string, unknown>[] {
  // `ask` is offered only to interactive root runs; these admissions are not interactive.
  return withSessionTools(
    provider,
    baseToolDefinitions(provider, descriptions, enabled) as ControlValue[],
  ).flatMap((tool) => {
    const entry = tool as Record<string, unknown>;
    const declarations = entry["functionDeclarations"];
    if (Array.isArray(declarations))
      return [
        {
          ...entry,
          functionDeclarations: declarations.filter(
            (d) => toolName(d) !== "ask" && (toolName(d) !== "wait" || enabled.command === true),
          ),
        },
      ];
    if (toolName(entry) === "ask") return [];
    // Strict dialects list every property as required, background (null) included.
    if (
      toolName(entry) === "command" &&
      (provider === "responses" || provider === "chat-completions")
    )
      return [strictBackground(entry)];
    // `wait` follows background commands, so it is offered only with the command tool.
    return toolName(entry) === "wait" && enabled.command !== true ? [] : [entry];
  });
}

function withBackgroundRequired(parameters: { readonly required?: readonly string[] }): unknown {
  const required = (parameters.required ?? []).flatMap((name) =>
    name === "intent" ? ["background", "interactive", "timeoutSeconds", name] : [name],
  );
  return { ...parameters, required };
}

function strictBackground(entry: Record<string, unknown>): Record<string, unknown> {
  const fn = entry["function"] as Record<string, unknown> | undefined;
  if (fn === undefined)
    return { ...entry, parameters: withBackgroundRequired(entry["parameters"] as object) };
  return {
    ...entry,
    function: { ...fn, parameters: withBackgroundRequired(fn["parameters"] as object) },
  };
}

function baseToolDefinitions(
  provider: Provider,
  descriptions: FileToolDescriptions,
  enabled: { readonly write?: boolean; readonly command?: boolean } = {},
): readonly Record<string, unknown>[] {
  const definitions = [
    { name: "read", description: descriptions.read ?? defaultDescription, schema: readSchema },
    { name: "edit", description: descriptions.edit ?? defaultDescription, schema: editSchema },
    ...(enabled.write
      ? [
          {
            name: "write",
            description: descriptions.write ?? defaultDescription,
            schema: writeSchema,
          },
        ]
      : []),
    ...(provider === "responses" || provider === "chat-completions"
      ? [
          {
            name: "search",
            description: descriptions.search ?? defaultDescription,
            schema: searchSchema,
          },
        ]
      : []),
    ...(enabled.command
      ? [
          {
            name: "command",
            description: descriptions.command ?? defaultDescription,
            schema: commandSchema,
          },
        ]
      : []),
    {
      name: "workspace_search",
      description: descriptions.workspace_search ?? defaultDescription,
      schema: workspaceSearchSchema,
    },
    { name: "glob", description: descriptions.glob ?? defaultDescription, schema: globSchema },
  ];
  if (provider === "responses") {
    return definitions.map(({ name, description, schema }) => ({
      type: "function",
      name,
      description,
      parameters: schema,
      strict: true,
    }));
  }
  if (provider === "messages") {
    return definitions.map(({ name, description, schema }) => ({
      name,
      description,
      input_schema: schema,
    }));
  }
  if (provider === "generate-content") {
    return [
      {
        functionDeclarations: definitions.map(({ name, description, schema }) => ({
          name,
          description,
          parametersJsonSchema: schema,
        })),
      },
    ];
  }
  return definitions.map(({ name, description, schema }) => ({
    type: "function",
    function: { name, description, parameters: schema, strict: true },
  }));
}

function toolMetadata(provider: Provider, tools: unknown) {
  if (!Array.isArray(tools)) throw new Error("provider omitted tool definitions");
  const definitions = provider === "generate-content" ? tools[0]?.["functionDeclarations"] : tools;
  if (!Array.isArray(definitions)) throw new Error("provider omitted function declarations");
  return definitions.map((entry: unknown) => {
    const tool = provider === "chat-completions" && isRecord(entry) ? entry["function"] : entry;
    if (!isRecord(tool) || typeof tool["name"] !== "string") {
      throw new Error("provider omitted tool identity");
    }
    return {
      name: tool["name"],
      description: tool["description"],
      schema: tool["parameters"] ?? tool["input_schema"] ?? tool["parametersJsonSchema"],
    };
  });
}

function expectConfiguredTools(
  provider: Provider,
  tools: unknown,
  control: unknown,
  descriptions: FileToolDescriptions,
  configuredStrings: readonly string[],
) {
  const expected = structuredClone(control);
  if (!Array.isArray(expected)) throw new Error("control omitted tool definitions");
  const definitions =
    provider === "generate-content" ? expected[0]?.["functionDeclarations"] : expected;
  if (!Array.isArray(definitions)) throw new Error("control omitted function declarations");
  for (const entry of definitions) {
    const tool = provider === "chat-completions" && isRecord(entry) ? entry["function"] : entry;
    if (!isRecord(tool) || typeof tool["name"] !== "string")
      throw new Error("control omitted tool identity");
    const description = descriptions[tool["name"] as keyof FileToolDescriptions];
    if (description !== undefined) tool["description"] = description;
  }
  // Preserve the complete captured envelope, including wrappers and provider flags.
  expect(tools).toEqual(expected);
  const actual = toolMetadata(provider, tools);
  expect(actual).toEqual(
    toolMetadata(provider, control).map((tool) => ({
      ...tool,
      description: descriptions[tool.name as keyof FileToolDescriptions] ?? tool.description,
    })),
  );
  const unconfigured = actual.filter(
    (tool) => descriptions[tool.name as keyof FileToolDescriptions] === undefined,
  );
  for (const tool of unconfigured) {
    for (const configured of configuredStrings) expect(tool.description).not.toBe(configured);
  }
}

function createPeer(input: {
  readonly provider: Provider;
  readonly submit: (frame: Uint8Array) => Promise<ClientSubmitResult>;
  readonly journal: OpenJournal;
  readonly selection: Selection;
  readonly maxModelRequests: number;
  readonly fetcher: typeof fetch;
  readonly publish: (result: ClientTurnDisplayResult) => boolean;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly commandExecutor?: CommandToolExecutor;
}) {
  const common = {
    submit: async (frame: Uint8Array) => {
      const result = await input.submit(frame);
      if (result.admitted) await startAdmitted(input.journal, result.admitted);
      return result;
    },
    journal: input.journal,
    maxModelRequests: input.maxModelRequests,
    fetcher: input.fetcher,
    publish: input.publish,
    ...(input.commandExecutor === undefined ? {} : { commandExecutor: input.commandExecutor }),
    ...(input.toolDescriptions === undefined ? {} : { toolDescriptions: input.toolDescriptions }),
  };
  if (input.provider === "responses") {
    return createRuntimeClientPeer({ ...common, selection: input.selection });
  }
  if (input.provider === "messages") {
    return createRuntimeClientPeer({
      ...common,
      provider: input.provider,
      selection: input.selection,
      maxOutputTokens: 64,
    });
  }
  if (input.provider === "generate-content") {
    return createRuntimeClientPeer({
      ...common,
      provider: input.provider,
      selection: input.selection,
      maxOutputTokens: 64,
    });
  }
  return createRuntimeClientPeer({
    ...common,
    provider: input.provider,
    selection: input.selection,
    service: "openai",
  });
}

it("captured tool descriptions preserve native schemas and authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-descriptions-"));
  const workspace = join(temporary, "workspace");
  const file = join(workspace, "allowed", "notes.txt");
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  writeFileSync(file, "before\n");
  let journal: Journal | undefined;
  const peers: Array<ReturnType<typeof createRuntimeClientPeer>> = [];
  try {
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => ({ approvalId: "unused-edit" }),
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "notes", directory: "allowed", operations: ["read", "edit"] }] },
      owner,
      profiles: profiles(),
      journal: openedJournal,
    });

    const run = async (input: {
      readonly provider: Provider;
      readonly sequenceId: string;
      readonly apiKey: string;
      readonly descriptions: FileToolDescriptions;
      readonly responses: readonly Response[];
      readonly maxModelRequests: number;
      readonly mutateDescriptions?: () => void;
    }) => {
      const identity = {
        runtimeId: "runtime-1",
        historyId: "history-1",
        sessionId: `session-${input.sequenceId}`,
      };
      const submitHandler = createClientSubmitHandler({
        runtime,
        trusted: { identity, clientId: "client-a", execution },
      });
      let admitted: ClientSubmitResult["admitted"];
      const submit = async (frame: Uint8Array) => {
        const result = await submitHandler(frame);
        if (result.admitted) admitted = result.admitted;
        return result;
      };
      let fetchCount = 0;
      const bodies: Record<string, unknown>[] = [];
      const responses = [...input.responses];
      const fetcher: typeof fetch = async (_url, init) => {
        fetchCount++;
        bodies.push(requestBody(init));
        const response = responses.shift();
        if (!response) throw new Error("synthetic provider response was missing");
        return response;
      };
      const results: ClientTurnDisplayResult[] = [];
      const selection = {
        accountId: `account-${input.sequenceId}`,
        apiKey: input.apiKey,
        model: "synthetic-model",
      };
      const peer = createPeer({
        provider: input.provider,
        submit,
        journal: openedJournal,
        selection,
        maxModelRequests: input.maxModelRequests,
        fetcher,
        publish: (result) => {
          results.push(result);
          return true;
        },
        toolDescriptions: input.descriptions,
      });
      peers.push(peer);
      input.mutateDescriptions?.();
      try {
        const attempted = encodeRpcRequest("client.session.submit", "rpc-client-override", {
          sequenceId: "client-override",
          payload: { text: "Read this file", toolDescriptions: { read: "client wording" } },
          selectionRevision: issueClientSelectionToken({
            identity,
            clientId: "client-a",
            execution,
          }),
        });
        await expect(peer.sendFrame(attempted)).rejects.toThrow(
          "runtime did not admit client submission",
        );
        expect(fetchCount).toBe(0);
        expect(admitted).toBeUndefined();
        await peer.sendFrame(
          encodeRpcRequest("client.session.submit", `rpc-${input.sequenceId}`, {
            sequenceId: input.sequenceId,
            payload: { text: "Read the approved notes file." },
            selectionRevision: issueClientSelectionToken({
              identity,
              clientId: "client-a",
              execution,
            }),
          }),
        );
      } finally {
        peer.dispose();
      }
      return { results, bodies, fetchCount, admitted };
    };

    const controls = new Map<Provider, unknown>();
    for (const provider of ["responses", "messages", "generate-content"] as const) {
      const response =
        provider === "responses"
          ? responsesFrame("control-response", [
              {
                id: "control-final",
                type: "message",
                status: "completed",
                role: "assistant",
                content: [{ type: "output_text", text: "Control complete." }],
              },
            ])
          : provider === "messages"
            ? messagesFrame("control-message", [{ type: "text", text: "Control complete." }])
            : generateContentFrame([{ text: "Control complete." }]);
      const control = await run({
        provider,
        sequenceId: `control-${provider}`,
        apiKey: `synthetic-control-${provider}-key`,
        descriptions: {},
        maxModelRequests: 1,
        responses: [response],
      });
      expect(control.results).toMatchObject([{ status: "completed", text: "Control complete." }]);
      expect(control.bodies).toHaveLength(1);
      expect(control.bodies[0]?.["tools"]).toEqual(expectedToolDefinitions(provider, {}));
      controls.set(provider, control.bodies[0]?.["tools"]);
    }
    const configuredStrings = [
      "Read approved notes only.",
      "Late bootstrap mutation.",
      "Replace only the approved note.",
      "Read only the selected note.",
    ];
    const expectPartialTools = (
      provider: Provider,
      tools: unknown,
      descriptions: FileToolDescriptions,
    ) => {
      const control = controls.get(provider);
      if (!control) throw new Error("provider control was not captured");
      expectConfiguredTools(provider, tools, control, descriptions, configuredStrings);
    };

    const responseDescriptions = { read: "Read approved notes only." };
    const responses = await run({
      provider: "responses",
      sequenceId: "responses",
      apiKey: "synthetic-responses-key",
      descriptions: responseDescriptions,
      maxModelRequests: 2,
      mutateDescriptions: () => {
        responseDescriptions.read = "Late bootstrap mutation.";
      },
      responses: [
        responsesFrame("response-read", [
          {
            id: "read-item",
            type: "function_call",
            call_id: "permitted-read",
            name: "read",
            arguments: JSON.stringify({ path: "allowed/notes.txt" }),
          },
        ]),
        responsesFrame("response-final", [
          {
            id: "final-item",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "Read approved file." }],
          },
        ]),
      ],
    });
    expect(responses.fetchCount).toBe(2);
    expect(responses.results).toMatchObject([{ status: "completed", text: "Read approved file." }]);
    for (const body of responses.bodies) {
      expectPartialTools("responses", body["tools"], { read: "Read approved notes only." });
    }
    const continuation = responses.bodies[1]?.["input"];
    if (!Array.isArray(continuation)) throw new Error("Responses continuation omitted its input");
    const readCall = continuation.find(
      (item) =>
        isRecord(item) && item["type"] === "function_call" && item["call_id"] === "permitted-read",
    );
    expect(readCall).toMatchObject({
      type: "function_call",
      call_id: "permitted-read",
      name: "read",
      arguments: JSON.stringify({ path: "allowed/notes.txt" }),
    });
    const readOutput = continuation.find(
      (item) =>
        isRecord(item) &&
        item["type"] === "function_call_output" &&
        item["call_id"] === "permitted-read",
    );
    if (!isRecord(readOutput) || typeof readOutput["output"] !== "string") {
      throw new Error("Responses continuation omitted the admitted read result");
    }
    expect(JSON.parse(readOutput["output"])).toMatchObject({
      status: "completed",
      operation: "read",
      text: "before\n",
      revision: `sha256:${createHash("sha256").update("before\n").digest("hex")}`,
    });
    if (!responses.admitted) throw new Error("runtime omitted the admitted file tools");
    expect(responses.admitted.admission.profileId).toBe("profile-a");

    const messages = await run({
      provider: "messages",
      sequenceId: "messages",
      apiKey: "synthetic-messages-key",
      descriptions: { edit: "Replace only the approved note." },
      maxModelRequests: 1,
      responses: [
        messagesFrame("messages-unknown", [
          {
            type: "tool_use",
            id: "unknown-tool",
            name: "remove",
            input: { path: "allowed/notes.txt" },
          },
        ]),
      ],
    });
    expect(messages.fetchCount).toBe(1);
    expect(messages.results).toMatchObject([{ status: "invalid-tool-batch" }]);
    expectPartialTools("messages", messages.bodies[0]?.["tools"], {
      edit: "Replace only the approved note.",
    });

    const generated = await run({
      provider: "generate-content",
      sequenceId: "generate-content",
      apiKey: "synthetic-generate-content-key",
      descriptions: { read: "Read only the selected note." },
      maxModelRequests: 1,
      responses: [generateContentFrame([{ text: "The file is available." }])],
    });
    expect(generated.fetchCount).toBe(1);
    expect(generated.results).toMatchObject([
      { status: "completed", text: "The file is available." },
    ]);
    expectPartialTools("generate-content", generated.bodies[0]?.["tools"], {
      read: "Read only the selected note.",
    });

    let validationFetches = 0;
    const validationHandler = createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "invalid" },
        clientId: "client-a",
        execution,
      },
    });
    const credentialDescriptions = [
      "read",
      "edit",
      "write",
      "search",
      "workspace_search",
      "command",
    ].map((key) => ({
      [key]: "synthetic-credential-must-not-be-reflected",
    }));
    const accessorDescription = Object.defineProperty({}, "search", {
      enumerable: true,
      get: () => "not plain data",
    });
    const invalidDescriptions: readonly unknown[] = [
      { remove: "not an executable tool" },
      { read: "x".repeat(4_097) },
      { command: "  \n" },
      accessorDescription,
      ...credentialDescriptions,
    ];
    // test-lint-allow vacuous-universal: invalidDescriptions is a fixed literal list.
    for (const descriptions of invalidDescriptions) {
      let error: unknown;
      try {
        createPeer({
          provider: "responses",
          submit: validationHandler,
          journal: openedJournal,
          selection: {
            accountId: "invalid-account",
            apiKey: "synthetic-credential-must-not-be-reflected",
            model: "synthetic-model",
          },
          maxModelRequests: 1,
          fetcher: async () => {
            validationFetches++;
            return new Response();
          },
          publish: () => true,
          toolDescriptions: descriptions as FileToolDescriptions,
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).not.toContain("synthetic-credential-must-not-be-reflected");
    }
    expect(validationFetches).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("before\n");
  } finally {
    for (const peer of peers) peer.dispose();
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("captured descriptions cover all available tools without changing authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-description-projection-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  let journal: Journal | undefined;
  try {
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;
    const owner: ManagedFileOwnerPort = {
      requestEdit: async () => ({ approvalId: "unused-edit" }),
      requestWrite: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const writableRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "notes", directory: "allowed", operations: ["read", "edit", "write"] }],
      },
      owner,
      profiles: profiles(),
      journal: openedJournal,
    });
    const readOnlyRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "notes", directory: "allowed", operations: ["read", "edit"] }] },
      owner,
      profiles: profiles(),
      journal: openedJournal,
    });
    const commandExecutor: CommandToolExecutor = {
      execute: async () => {
        throw new Error("description projection must not execute a command");
      },
    };
    const overrides = {
      read: "Read from the selected authorized workspace path.",
      edit: "Edit the selected authorized file after approval.",
      write: "Write only the selected authorized file after approval.",
      search: "Search the selected authorized file within the requested range.",
      workspace_search: "Search authorized workspace files with explicit exclusions.",
      command: "Request the approved direct executable with explicit arguments.",
    };
    const providers: readonly Provider[] = [
      "responses",
      "messages",
      "generate-content",
      "chat-completions",
    ];
    const responseFor = (provider: Provider) => {
      if (provider === "responses") {
        return responsesFrame("descriptions-responses", [
          {
            id: "descriptions-responses-final",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "Descriptions projected." }],
          },
        ]);
      }
      if (provider === "messages") {
        return messagesFrame("descriptions-messages", [
          { type: "text", text: "Descriptions projected." },
        ]);
      }
      if (provider === "generate-content") {
        return generateContentFrame([{ text: "Descriptions projected." }]);
      }
      return chatCompletionsFrame("Descriptions projected.");
    };
    const run = async (input: {
      readonly runtime: RuntimeFileExecutionOwner;
      readonly provider: Provider;
      readonly sequenceId: string;
      readonly descriptions: FileToolDescriptions;
      readonly mutateDescriptions?: () => void;
      readonly allowCommand: boolean;
    }) => {
      const submitHandler = createClientSubmitHandler({
        runtime: input.runtime,
        trusted: {
          identity: {
            runtimeId: "runtime-descriptions",
            historyId: "history-descriptions",
            sessionId: `session-${input.sequenceId}`,
          },
          clientId: "client-descriptions",
          execution,
        },
      });
      const bodies: Record<string, unknown>[] = [];
      const results: ClientTurnDisplayResult[] = [];
      const peer = createPeer({
        provider: input.provider,
        submit: submitHandler,
        journal: openedJournal,
        selection: {
          accountId: `account-${input.sequenceId}`,
          apiKey: `synthetic-${input.sequenceId}-key`,
          model: "synthetic-model",
        },
        maxModelRequests: 1,
        fetcher: async (_url, init) => {
          bodies.push(requestBody(init));
          return responseFor(input.provider);
        },
        publish: (result) => {
          results.push(result);
          return true;
        },
        toolDescriptions: input.descriptions,
        ...(input.allowCommand ? { commandExecutor } : {}),
      });
      input.mutateDescriptions?.();
      try {
        await peer.sendFrame(
          encodeRpcRequest("client.session.submit", `rpc-${input.sequenceId}`, {
            sequenceId: input.sequenceId,
            payload: { text: "Summarize the selected workspace." },
            selectionRevision: issueClientSelectionToken({
              identity: {
                runtimeId: "runtime-descriptions",
                historyId: "history-descriptions",
                sessionId: `session-${input.sequenceId}`,
              },
              clientId: "client-descriptions",
              execution,
            }),
          }),
        );
      } finally {
        peer.dispose();
      }
      return { bodies, results };
    };

    // Capture every provider before applying overrides, so later runs cannot
    // silently inherit another provider's configured wording or schema prose.
    const controls = new Map<Provider, unknown>();
    for (const provider of providers) {
      const control = await run({
        runtime: writableRuntime,
        provider,
        sequenceId: `control-${provider}`,
        descriptions: {},
        allowCommand: true,
      });
      expect(control.results).toMatchObject([
        { status: "completed", text: "Descriptions projected." },
      ]);
      expect(control.bodies).toHaveLength(1);
      expect(control.bodies[0]?.["tools"]).toEqual(
        expectedToolDefinitions(provider, {}, { write: true, command: true }),
      );
      controls.set(provider, control.bodies[0]?.["tools"]);
    }

    for (const provider of providers) {
      const captured = { ...overrides };
      const bodies = await run({
        runtime: writableRuntime,
        provider,
        sequenceId: `enabled-${provider}`,
        descriptions: captured,
        mutateDescriptions: () => {
          captured.read = "Late read description mutation.";
          captured.edit = "Late edit description mutation.";
          captured.write = "Late write description mutation.";
          captured.search = "Late search description mutation.";
          captured.command = "Late command description mutation.";
        },
        allowCommand: true,
      });
      expect(bodies.results).toMatchObject([
        { status: "completed", text: "Descriptions projected." },
      ]);
      expect(bodies.bodies).toHaveLength(1);
      expect(bodies.bodies[0]?.["tools"]).toEqual(
        expectedToolDefinitions(provider, overrides, { write: true, command: true }),
      );

      const partial = await run({
        runtime: writableRuntime,
        provider,
        sequenceId: `partial-${provider}`,
        descriptions: { read: overrides.read },
        allowCommand: true,
      });
      expect(partial.results).toMatchObject([
        { status: "completed", text: "Descriptions projected." },
      ]);
      expect(partial.bodies).toHaveLength(1);
      const control = controls.get(provider);
      if (!control) throw new Error("provider control was not captured");
      expectConfiguredTools(
        provider,
        bodies.bodies[0]?.["tools"],
        control,
        overrides,
        Object.values(overrides),
      );
      expectConfiguredTools(
        provider,
        partial.bodies[0]?.["tools"],
        control,
        { read: overrides.read },
        [...Object.values(overrides), ...Object.values(captured)],
      );

      const disabledBodies = await run({
        runtime: readOnlyRuntime,
        provider,
        sequenceId: `disabled-${provider}`,
        descriptions: overrides,
        allowCommand: false,
      });
      expect(disabledBodies.results).toMatchObject([
        { status: "completed", text: "Descriptions projected." },
      ]);
      expect(disabledBodies.bodies).toHaveLength(1);
      expect(disabledBodies.bodies[0]?.["tools"]).toEqual(
        expectedToolDefinitions(provider, overrides),
      );
    }

    const fingerprintAdmission = await createClientSubmitHandler({
      runtime: writableRuntime,
      trusted: {
        identity: {
          runtimeId: "runtime-descriptions",
          historyId: "history-descriptions",
          sessionId: "session-description-fingerprint",
        },
        clientId: "client-descriptions",
        execution,
      },
    })(
      encodeRpcRequest("client.session.submit", "rpc-description-fingerprint", {
        sequenceId: "description-fingerprint",
        payload: { text: "Summarize the selected workspace." },
        selectionRevision: issueClientSelectionToken({
          identity: {
            runtimeId: "runtime-descriptions",
            historyId: "history-descriptions",
            sessionId: "session-description-fingerprint",
          },
          clientId: "client-descriptions",
          execution,
        }),
      }),
    );
    const admitted = fingerprintAdmission.admitted;
    if (!admitted) throw new Error("description fingerprint submission was not admitted");
    await startAdmitted(openedJournal, admitted);

    let releaseProvider: (() => void) | undefined;
    let announceRequest: (() => void) | undefined;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const requestStarted = new Promise<void>((resolve) => {
      announceRequest = resolve;
    });
    const fingerprintBodies: Record<string, unknown>[] = [];
    const firstDescriptions = { ...overrides };
    const firstTurn = runAdmittedResponsesFileLoop({
      admitted,
      selection: {
        accountId: "account-description-fingerprint",
        apiKey: "synthetic-description-fingerprint-key",
        model: "synthetic-model",
      },
      journal: openedJournal,
      maxModelRequests: 1,
      toolDescriptions: firstDescriptions,
      commandExecutor,
      fetcher: async (_url, init) => {
        fingerprintBodies.push(requestBody(init));
        announceRequest?.();
        await providerGate;
        return responsesFrame("description-fingerprint-final", [
          {
            id: "description-fingerprint-final-item",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "Descriptions projected." }],
          },
        ]);
      },
    });
    await requestStarted;
    let staleFetcherCalls = 0;
    const changedDescriptions = { ...firstDescriptions, search: "Different search wording." };
    const conflictingTurn = runAdmittedResponsesFileLoop({
      admitted,
      selection: {
        accountId: "account-description-fingerprint",
        apiKey: "synthetic-description-fingerprint-key",
        model: "synthetic-model",
      },
      journal: openedJournal,
      maxModelRequests: 1,
      toolDescriptions: changedDescriptions,
      commandExecutor,
      fetcher: async () => {
        staleFetcherCalls++;
        throw new Error("a changed description must not reuse the first executor");
      },
    });
    releaseProvider?.();
    const [firstResult, conflictingResult] = await Promise.all([firstTurn, conflictingTurn]);
    expect(firstResult).toMatchObject({ status: "completed" });
    expect(conflictingResult).toMatchObject({
      status: "reconciliation-required",
      reason: "provider-intent",
    });
    expect(staleFetcherCalls).toBe(0);
    expect(fingerprintBodies[0]?.["tools"]).toEqual(
      expectedToolDefinitions("responses", firstDescriptions, { write: true, command: true }),
    );
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("selected Skill resource descriptions remain trusted text", () => {
  expect(
    captureFileToolDescriptions(
      { read_skill_resource: "Read selected supporting data" },
      "private-key",
    ),
  ).toEqual({ read_skill_resource: "Read selected supporting data" });
  expect(() =>
    captureFileToolDescriptions({ read_skill_resource: "private-key" }, "private-key"),
  ).toThrow("runtime tool descriptions must not contain the selected credential");
});
