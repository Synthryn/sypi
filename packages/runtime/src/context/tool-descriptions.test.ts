import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { captureFileToolDescriptions, type FileToolDescriptions } from "./tool-descriptions.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { encodeRpcRequest } from "../../../protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileDefinition, ProfileEntry, SectionSchemas } from "../profiles/resolve.ts";
import { createClientSubmitHandler, type ClientSubmitResult } from "../sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { openJournal, type Journal, type OpenJournal } from "../storage/journal.ts";
import type { ManagedFileOwnerPort } from "../tools/managed-files.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
} from "../sessions/client-turn-peer.ts";
import type { CommandToolExecutor } from "../agent/file-turn-core.ts";
import { runAdmittedResponsesFileLoop } from "../agent/file-turn.ts";

const execution = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
const defaultRead =
  "Read an authorized workspace file, optionally as a bounded byte window without an edit revision.";
const defaultEdit = "Replace an authorized text file after user approval and revision checking.";
const defaultWrite =
  "Create an authorized text file or replace one only after the user approves the exact operation and target revision.";
const defaultSearch =
  "Search a bounded byte range of an authorized UTF-8 file for a literal query.";
const defaultCommand =
  "Request a direct command using an exact executable path, argument list, workspace-relative directory, and rationale. A trusted command grant is required; the runtime does not invoke a shell.";
const readSchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    range: {
      type: ["object", "null"],
      description: "Optional byte window; use null for a whole-file read with an edit revision.",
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
      description:
        'Use "target-absent" for create; for replace provide the current SHA-256 revision.',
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
      description: "Non-empty literal UTF-8 query up to 4096 bytes.",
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
const commandSchema = {
  type: "object",
  properties: {
    executable: { type: "string", minLength: 1 },
    argv: { type: "array", items: { type: "string" }, maxItems: 256 },
    cwd: { type: "string", minLength: 1 },
    why: { type: "string", maxLength: 4_096 },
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
        item_id: item["id"] as string,
        arguments: item["arguments"] as string,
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

function expectedToolDefinitions(
  provider: Provider,
  descriptions: FileToolDescriptions,
  enabled: { readonly write?: boolean; readonly command?: boolean } = {},
): readonly Record<string, unknown>[] {
  const definitions = [
    { name: "read", description: descriptions.read ?? defaultRead, schema: readSchema },
    { name: "edit", description: descriptions.edit ?? defaultEdit, schema: editSchema },
    ...(enabled.write
      ? [{ name: "write", description: descriptions.write ?? defaultWrite, schema: writeSchema }]
      : []),
    ...(provider === "responses" || provider === "chat-completions"
      ? [
          {
            name: "search",
            description: descriptions.search ?? defaultSearch,
            schema: searchSchema,
          },
        ]
      : []),
    ...(enabled.command
      ? [
          {
            name: "command",
            description: descriptions.command ?? defaultCommand,
            schema: commandSchema,
          },
        ]
      : []),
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
    submit: input.submit,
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
  const temporary = mkdtempSync(join(tmpdir(), "sypi-tool-descriptions-"));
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
          execution,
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
            execution,
          }),
        );
      } finally {
        peer.dispose();
      }
      return { results, bodies, fetchCount, admitted };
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
    expect(responses.bodies.map((body) => body["tools"])).toEqual(
      Array.from({ length: 2 }, () =>
        expectedToolDefinitions("responses", {
          read: "Read approved notes only.",
          edit: defaultEdit,
        }),
      ),
    );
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
    expect(messages.bodies[0]?.["tools"]).toEqual(
      expectedToolDefinitions("messages", {
        read: defaultRead,
        edit: "Replace only the approved note.",
      }),
    );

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
    expect(generated.bodies[0]?.["tools"]).toEqual(
      expectedToolDefinitions("generate-content", {
        read: "Read only the selected note.",
        edit: defaultEdit,
      }),
    );

    let validationFetches = 0;
    const validationHandler = createClientSubmitHandler({
      runtime,
      trusted: {
        identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "invalid" },
        clientId: "client-a",
        execution,
      },
    });
    const credentialDescriptions = ["read", "edit", "write", "search", "command"].map((key) => ({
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
  const temporary = mkdtempSync(join(tmpdir(), "sypi-tool-description-projection-"));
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
            execution,
          }),
        );
      } finally {
        peer.dispose();
      }
      return { bodies, results };
    };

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
        execution,
      }),
    );
    const admitted = fingerprintAdmission.admitted;
    if (!admitted) throw new Error("description fingerprint submission was not admitted");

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
