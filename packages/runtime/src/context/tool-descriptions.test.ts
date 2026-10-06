import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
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
import type { FileToolDescriptions } from "./tool-descriptions.ts";

const execution = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
const defaultRead = "Read an authorized UTF-8 text file in the admitted workspace.";
const defaultEdit = "Replace an authorized text file after user approval and revision checking.";
const readSchema = {
  type: "object",
  properties: { path: { type: "string", minLength: 1 } },
  required: ["path"],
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

type Provider = "responses" | "messages" | "generate-content";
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

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function expectedToolDefinitions(
  provider: Provider,
  descriptions: { readonly read: string; readonly edit: string },
): readonly Record<string, unknown>[] {
  if (provider === "responses") {
    return [
      {
        type: "function",
        name: "read",
        description: descriptions.read,
        parameters: readSchema,
        strict: true,
      },
      {
        type: "function",
        name: "edit",
        description: descriptions.edit,
        parameters: editSchema,
        strict: true,
      },
    ];
  }
  if (provider === "messages") {
    return [
      { name: "read", description: descriptions.read, input_schema: readSchema },
      { name: "edit", description: descriptions.edit, input_schema: editSchema },
    ];
  }
  return [
    {
      functionDeclarations: [
        { name: "read", description: descriptions.read, parametersJsonSchema: readSchema },
        { name: "edit", description: descriptions.edit, parametersJsonSchema: editSchema },
      ],
    },
  ];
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
}) {
  const common = {
    submit: input.submit,
    journal: input.journal,
    maxModelRequests: input.maxModelRequests,
    fetcher: input.fetcher,
    publish: input.publish,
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
  return createRuntimeClientPeer({
    ...common,
    provider: input.provider,
    selection: input.selection,
    maxOutputTokens: 64,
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
    const invalidDescriptions: readonly unknown[] = [
      { remove: "not an executable tool" },
      { read: "x".repeat(4_097) },
      { read: "synthetic-credential-must-not-be-reflected" },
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
