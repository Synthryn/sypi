import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { openJournal } from "../storage/journal.ts";
import { openSessionViewStore } from "../storage/session-views.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeProvider,
} from "../service/application.ts";

type Format = "responses" | "messages" | "generate-content";

interface CapturedRequest {
  readonly url: string;
  readonly body: ControlObject;
}

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

function isObject(value: unknown): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function response(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function responsesReply(id: string, text: string): string {
  const item = {
    id: `${id}-message`,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return [
    event("response.output_item.added", {
      response_id: id,
      output_index: 0,
      item: { id: item.id, type: "message", role: "assistant", content: [] },
    }),
    event("response.output_text.delta", {
      response_id: id,
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      delta: text,
    }),
    event("response.output_text.done", {
      response_id: id,
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      text,
    }),
    event("response.output_item.done", { response_id: id, output_index: 0, item }),
    event("response.completed", {
      response_id: id,
      response: { id, status: "completed", output: [item] },
    }),
  ].join("");
}

function responsesToolCall(id: string): string {
  const item = {
    id: `${id}-call-item`,
    type: "function_call",
    call_id: "provider-read-call",
    name: "read",
    arguments: JSON.stringify({ path: "allowed/notes.txt" }),
  };
  return [
    event("response.output_item.added", {
      response_id: id,
      output_index: 0,
      item: { ...item, arguments: "" },
    }),
    event("response.function_call_arguments.delta", {
      response_id: id,
      item_id: item.id,
      output_index: 0,
      delta: item.arguments,
    }),
    event("response.function_call_arguments.done", {
      response_id: id,
      item_id: item.id,
      output_index: 0,
      arguments: item.arguments,
    }),
    event("response.output_item.done", { response_id: id, output_index: 0, item }),
    event("response.completed", {
      response_id: id,
      response: { id, status: "completed", output: [item] },
    }),
  ].join("");
}

function responsesOpaqueReply(id: string, payload: string): string {
  const item = { id: `${id}-opaque`, type: "provider_opaque_input", payload };
  return [
    event("response.output_item.added", { response_id: id, output_index: 0, item }),
    event("response.output_item.done", { response_id: id, output_index: 0, item }),
    event("response.completed", {
      response_id: id,
      response: { id, status: "completed", output: [item] },
    }),
  ].join("");
}

function messagesReply(id: string, text: string): string {
  return [
    event("message_start", {
      message: {
        type: "message",
        id,
        model: "synthetic-model",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    event("content_block_start", { index: 0, content_block: { type: "text", text } }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    event("message_stop", {}),
  ].join("");
}

function messagesToolCall(id: string): string {
  return [
    event("message_start", {
      message: {
        type: "message",
        id,
        model: "synthetic-model",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    event("content_block_start", {
      index: 0,
      content_block: {
        type: "tool_use",
        id: "provider-read-call",
        name: "read",
        input: { path: "allowed/notes.txt" },
      },
    }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", {
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    event("message_stop", {}),
  ].join("");
}

function generateContentReply(text: string): string {
  return `data: ${JSON.stringify({
    candidates: [
      {
        index: 0,
        content: { role: "model", parts: [{ text }] },
        finishReason: "STOP",
      },
    ],
  })}\n\n`;
}

function generateContentToolCall(): string {
  return `data: ${JSON.stringify({
    candidates: [
      {
        index: 0,
        content: {
          role: "model",
          parts: [
            { functionCall: { name: "read", args: { path: "allowed/notes.txt" } } },
            { functionCall: { name: "read", args: { path: "allowed/notes.txt" } } },
          ],
        },
        finishReason: "STOP",
      },
    ],
  })}\n\n`;
}

function providerFor(
  format: Format,
  accountId: string,
  requests: CapturedRequest[],
): PrivateRuntimeProvider {
  let requestNumber = 0;
  const base = {
    label: `Synthetic ${format}`,
    credentialReference: `credential-${format}`,
    modelReference: `model-${format}`,
    selection: { accountId, apiKey: `synthetic-key-${format}`, model: `model-${format}` },
    fetcher: async (input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
      if (typeof init?.body !== "string")
        throw new Error("provider request body was not serialized");
      requests.push({
        url: input instanceof URL ? input.href : typeof input === "string" ? input : input.url,
        body: object(JSON.parse(init.body) as unknown),
      });
      const id = `${format}-${++requestNumber}`;
      const text = `answer-${requestNumber - 1}`;
      const fixture =
        requestNumber === 1
          ? format === "responses"
            ? responsesToolCall(id)
            : format === "messages"
              ? messagesToolCall(id)
              : generateContentToolCall()
          : format === "responses"
            ? responsesReply(id, text)
            : format === "messages"
              ? messagesReply(id, text)
              : generateContentReply(text);
      return response(fixture);
    },
  };
  if (format === "messages" || format === "generate-content") {
    return { ...base, kind: format, maxOutputTokens: 32 };
  }
  return base;
}

function nativeUser(format: Format, text: string): ControlValue {
  return format === "generate-content"
    ? { role: "user", parts: [{ text }] }
    : { role: "user", content: text };
}

function nativeAssistant(format: Format, responseNumber: number, text: string): ControlValue {
  if (format === "responses") {
    return {
      id: `responses-${responseNumber}-message`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    };
  }
  if (format === "messages") return { role: "assistant", content: [{ type: "text", text }] };
  return { role: "model", parts: [{ text }] };
}

function rpcResult(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return envelope.result;
}

let requestNumber = 0;
async function connect(application: PrivateRuntimeApplication): Promise<PrivateLocalConnection> {
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "private-user",
  });
  return client;
}

async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<ControlValue> {
  let resolveTerminal!: () => void;
  const terminal = new Promise<void>((resolve) => {
    resolveTerminal = resolve;
  });
  let detach: (() => void) | undefined;
  if (method === "client.session.submit") {
    const snapshot = object(await rpc(client, "client.queue.snapshot", {}));
    detach = client.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification" || notice.method !== "runtime.queue.changed") return;
      const rows = object(notice.params)["rows"];
      if (
        Array.isArray(rows) &&
        rows.some((row) => {
          const entry = object(row);
          return (
            object(entry["scope"])["submissionId"] === params["sequenceId"] &&
            (entry["state"] === "completed" ||
              entry["state"] === "failed" ||
              entry["state"] === "cancelled")
          );
        })
      )
        resolveTerminal();
    });
    await rpc(client, "client.queue.follow", {
      epoch: snapshot["epoch"],
      cursor: snapshot["cursor"],
    });
  }
  try {
    const value = rpcResult(
      parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest(method, `request-context-${++requestNumber}`, params),
        ),
      ),
    );
    if (detach && object(value)["status"] === "admitted") await terminal;
    return value;
  } finally {
    detach?.();
  }
}

function historyIdentity(snapshot: ControlObject): EventHistoryIdentity {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  return object(projection["identity"]) as unknown as EventHistoryIdentity;
}

async function close(
  client: PrivateLocalConnection | undefined,
  application: PrivateRuntimeApplication | undefined,
): Promise<void> {
  await client?.close().catch(() => undefined);
  if (application) {
    await application.waitForActiveDispatches();
    await application.close();
  }
}

function frameByteLength(value: ControlValue): number {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("capacity fixture was not JSON-compatible");
  return new TextEncoder().encode(`${json}\n`).byteLength;
}

async function readJournalSubmission(
  stateDirectory: string,
  identity: EventHistoryIdentity,
  submissionId: string,
) {
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    return await journal.readSubmission({
      identity,
      clientId: "private-user",
      submissionId,
    });
  } finally {
    await journal.close();
  }
}

it.each(["responses", "messages", "generate-content"] as const)(
  "%s instructions and prior conversation reach admitted provider requests",
  async (format) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-request-context-"));
    const instructions = "Use the saved concise style.";
    const fileText = "captured file output";
    const fileRevision = `sha256:${createHash("sha256").update(fileText).digest("hex")}`;
    const toolResult = {
      status: "completed",
      operation: "read",
      text: fileText,
      revision: fileRevision,
    };
    const expectedInputs = {
      responses: [
        { role: "user", content: "first question" },
        {
          id: "responses-1-call-item",
          type: "function_call",
          call_id: "provider-read-call",
          name: "read",
          arguments: JSON.stringify({ path: "allowed/notes.txt" }),
        },
        {
          type: "function_call_output",
          call_id: "provider-read-call",
        },
        {
          id: "responses-2-message",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "answer-1", annotations: [] }],
        },
        { role: "user", content: "second question" },
      ],
      messages: [
        { role: "user", content: "first question" },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "provider-read-call",
              name: "read",
              input: { path: "allowed/notes.txt" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "provider-read-call",
            },
          ],
        },
        { role: "assistant", content: [{ type: "text", text: "answer-1" }] },
        { role: "user", content: "second question" },
      ],
      "generate-content": [
        { role: "user", parts: [{ text: "first question" }] },
        {
          role: "model",
          parts: [
            { functionCall: { name: "read", args: { path: "allowed/notes.txt" } } },
            { functionCall: { name: "read", args: { path: "allowed/notes.txt" } } },
          ],
        },
        {
          role: "user",
          parts: [
            { functionResponse: { name: "read", response: toolResult } },
            { functionResponse: { name: "read", response: toolResult } },
          ],
        },
        { role: "model", parts: [{ text: "answer-1" }] },
        { role: "user", parts: [{ text: "second question" }] },
      ],
    } satisfies Record<Format, readonly ControlValue[]>;

    try {
      const stateDirectory = join(temporary, format, "state");
      const workspaceDirectory = join(temporary, format, "workspace");
      mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
      mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
      writeFileSync(join(workspaceDirectory, "allowed", "notes.txt"), fileText);
      const requests: CapturedRequest[] = [];
      const provider = providerFor(format, `account-${format}`, requests);
      let application: PrivateRuntimeApplication | undefined;
      let client: PrivateLocalConnection | undefined;
      let reopenedApplication: PrivateRuntimeApplication | undefined;
      let reopenedClient: PrivateLocalConnection | undefined;
      let mismatchApplication: PrivateRuntimeApplication | undefined;
      let mismatchClient: PrivateLocalConnection | undefined;
      let recoveryApplication: PrivateRuntimeApplication | undefined;
      let recoveryClient: PrivateLocalConnection | undefined;
      try {
        const options = {
          stateDirectory,
          workspaceDirectory,
          provider,
          grants: [{ id: "read-grant", directory: "allowed", operations: ["read"] as const }],
        };
        application = await startPrivateRuntimeApplication(options);
        client = await connect(application);
        const approvals: Promise<ControlValue>[] = [];
        const detachApprovals = client.onFrame((frame) => {
          const notice = parseRpcEnvelope(frame);
          if (notice.kind === "notification" && notice.method === "runtime.approval.pending") {
            if (!client) throw new Error("Approval client closed");
            approvals.push(
              rpc(client, "client.approval.decide", {
                approval: object(notice.params),
                decision: "allow-once",
              }),
            );
          }
        });
        const opened = object(await rpc(client, "client.runtime.open", {}));
        const identity = historyIdentity(opened);
        const profileId = object(opened["profile"])["id"];
        if (typeof profileId !== "string") throw new Error("selected profile id was missing");
        await rpc(client, "client.profile.instructions.set", { profileId, text: instructions });
        const saved = object(await rpc(client, "client.profile.save", { profileId }));
        expect(object(saved["result"])["status"]).toBe("saved");
        const selected = object(await rpc(client, "client.runtime.open", {}));
        await rpc(client, "client.session.submit", {
          sequenceId: `${format}-first`,
          payload: { text: "first question" },
          selectionRevision: selected["selectionRevision"],
        });
        expect(requests).toHaveLength(2);
        detachApprovals();
        expect(approvals.length).toBeGreaterThan(0);
        for (const approval of await Promise.all(approvals))
          expect(approval).toMatchObject({ decision: "allow-once" });
        await close(client, application);
        client = undefined;
        application = undefined;

        reopenedApplication = await startPrivateRuntimeApplication({
          ...options,
        });
        reopenedClient = await connect(reopenedApplication);
        const reopened = object(await rpc(reopenedClient, "client.runtime.open", {}));
        expect(object(reopened["profile"])["id"]).toBe(profileId);
        expect(requests).toHaveLength(2);
        await rpc(reopenedClient, "client.session.submit", {
          sequenceId: `${format}-second`,
          payload: { text: "second question" },
          selectionRevision: reopened["selectionRevision"],
        });
        expect(requests).toHaveLength(3);
        const secondBody = requests[2]?.body;
        if (!secondBody) throw new Error("second provider request was not captured");
        const historyField =
          format === "responses" ? "input" : format === "messages" ? "messages" : "contents";
        const actualHistory = secondBody[historyField];
        if (!Array.isArray(actualHistory)) throw new Error("provider request omitted history");
        const structuralHistory = actualHistory.map((record) => {
          const item = object(record);
          if (format === "responses" && item["type"] === "function_call_output") {
            return Object.fromEntries(Object.entries(item).filter(([key]) => key !== "output"));
          }
          if (format === "messages" && Array.isArray(item["content"])) {
            return {
              ...item,
              content: item["content"].map((block) => {
                const contentBlock = object(block);
                return contentBlock["type"] === "tool_result"
                  ? Object.fromEntries(
                      Object.entries(contentBlock).filter(([key]) => key !== "content"),
                    )
                  : contentBlock;
              }),
            };
          }
          return item;
        });
        const diagnosticJson = (value: unknown): string =>
          (JSON.stringify(value) ?? "undefined")
            .replaceAll(`synthetic-key-${format}`, "<credential-redacted>")
            .slice(0, 1500);
        const historyDiagnostic = `provider=${format} actual=${diagnosticJson(structuralHistory)} expected=${diagnosticJson(expectedInputs[format])}`;
        expect(structuralHistory, historyDiagnostic).toEqual(expectedInputs[format]);
        let projectedToolResult: { readonly wireType: string; readonly value: ControlValue | null };
        if (format === "responses") {
          const output = actualHistory
            .map(object)
            .find((item) => item["type"] === "function_call_output")?.["output"];
          projectedToolResult = {
            wireType: typeof output,
            value:
              typeof output === "string"
                ? parseControlFrame(new TextEncoder().encode(`${output}\n`)).value
                : null,
          };
        } else if (format === "messages") {
          const resultBlock = actualHistory
            .map(object)
            .flatMap((item) => (Array.isArray(item["content"]) ? item["content"] : []))
            .map(object)
            .find((block) => block["type"] === "tool_result");
          const content = resultBlock?.["content"];
          projectedToolResult = {
            wireType: typeof content,
            value:
              typeof content === "string"
                ? parseControlFrame(new TextEncoder().encode(`${content}\n`)).value
                : null,
          };
        } else {
          const functionResponse = actualHistory
            .map(object)
            .flatMap((item) => (Array.isArray(item["parts"]) ? item["parts"] : []))
            .map(object)
            .find((part) => isObject(part["functionResponse"]))?.["functionResponse"];
          projectedToolResult = {
            wireType:
              typeof functionResponse === "object" && functionResponse !== null
                ? "object"
                : typeof functionResponse,
            value:
              isObject(functionResponse) && functionResponse["response"] !== undefined
                ? functionResponse["response"]
                : null,
          };
        }
        expect(projectedToolResult).toEqual({
          wireType: format === "generate-content" ? "object" : "string",
          value: toolResult,
        });
        const instructionsField =
          format === "responses"
            ? "instructions"
            : format === "messages"
              ? "system"
              : "systemInstruction";
        expect(secondBody[instructionsField]).toEqual(
          format === "generate-content" ? { parts: [{ text: instructions }] } : instructions,
        );
        expect(secondBody).not.toHaveProperty("accountId");
        expect(JSON.stringify(secondBody)).not.toContain(`synthetic-key-${format}`);
        await close(reopenedClient, reopenedApplication);
        reopenedClient = undefined;
        reopenedApplication = undefined;

        mismatchApplication = await startPrivateRuntimeApplication({
          stateDirectory,
          workspaceDirectory,
          provider: providerFor(format, `account-changed-${format}`, requests),
          grants: options.grants,
        });
        mismatchClient = await connect(mismatchApplication);
        const mismatchSession = object(await rpc(mismatchClient, "client.runtime.open", {}));
        expect(requests).toHaveLength(3);
        await rpc(mismatchClient, "client.session.submit", {
          sequenceId: `${format}-changed-account`,
          payload: { text: "third question" },
          selectionRevision: mismatchSession["selectionRevision"],
        });
        expect(requests).toHaveLength(3);
        const mismatchSnapshot = object(await rpc(mismatchClient, "client.runtime.open", {}));
        const transcript = mismatchSnapshot["transcript"];
        if (!Array.isArray(transcript)) throw new Error("runtime snapshot omitted transcript");
        expect(object(transcript.at(-1))["content"]).toContain("Check the provider/account");
        expect(object(transcript.at(-1))["content"]).toContain("start a new session");

        await close(mismatchClient, mismatchApplication);
        mismatchClient = undefined;
        mismatchApplication = undefined;

        recoveryApplication = await startPrivateRuntimeApplication(options);
        recoveryClient = await connect(recoveryApplication);
        const recoverySession = object(await rpc(recoveryClient, "client.runtime.open", {}));
        expect(requests).toHaveLength(3);
        await rpc(recoveryClient, "client.session.submit", {
          sequenceId: `${format}-original-binding-recovery`,
          payload: { text: "recovery question" },
          selectionRevision: recoverySession["selectionRevision"],
        });
        expect(requests).toHaveLength(4);
        const recoveryBody = requests[3]?.body;
        if (!recoveryBody) throw new Error("original-binding recovery request was not captured");
        const recoveryHistory = [
          ...actualHistory,
          nativeAssistant(format, 3, "answer-2"),
          // The refused turn leaves no assistant reply; Messages and Generate Content
          // project consecutive user turns as one so providers see alternating roles.
          ...(format === "responses"
            ? [nativeUser(format, "third question"), nativeUser(format, "recovery question")]
            : format === "messages"
              ? [
                  {
                    role: "user",
                    content: [
                      { type: "text", text: "third question" },
                      { type: "text", text: "recovery question" },
                    ],
                  },
                ]
              : [
                  {
                    role: "user",
                    parts: [{ text: "third question" }, { text: "recovery question" }],
                  },
                ]),
        ];
        const recoveryDiagnostic = `provider=${format} actual=${diagnosticJson(recoveryBody[historyField])} expected=${diagnosticJson(recoveryHistory)}`;
        expect(recoveryBody[historyField], recoveryDiagnostic).toEqual(recoveryHistory);
        await close(recoveryClient, recoveryApplication);
        recoveryClient = undefined;
        recoveryApplication = undefined;

        const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
        try {
          const receipts = [];
          for (const submissionId of [
            `${format}-first`,
            `${format}-second`,
            `${format}-changed-account`,
            `${format}-original-binding-recovery`,
          ]) {
            const submission = await journal.readSubmission({
              identity,
              clientId: "private-user",
              submissionId,
            });
            receipts.push({
              submissionId,
              found: submission !== undefined,
              effectIds: (submission?.effects ?? []).map(({ effectId }) => effectId).toSorted(),
              outcomes: (submission?.effects ?? []).map(({ outcome }) => outcome),
            });
          }
          const providerRoundPrefix =
            format === "responses"
              ? "__sypi_file_loop_provider_round_"
              : format === "messages"
                ? "__sypi_messages_file_loop_round_"
                : "__sypi_generate_content_file_loop_round_";
          const readCallIds =
            format === "generate-content"
              ? ["generate-content-internal-call-1-0-0-0", "generate-content-internal-call-1-0-0-1"]
              : ["provider-read-call"];
          const expectedReceipts = [
            {
              submissionId: `${format}-first`,
              found: true,
              effectIds: [
                `${providerRoundPrefix}1__`,
                `${providerRoundPrefix}2__`,
                ...readCallIds,
              ].toSorted(),
              outcomes: [...readCallIds.map(() => "completed"), "completed", "completed"],
            },
            {
              submissionId: `${format}-second`,
              found: true,
              effectIds: [`${providerRoundPrefix}1__`],
              outcomes: ["completed"],
            },
            {
              submissionId: `${format}-changed-account`,
              found: true,
              effectIds: [],
              outcomes: [],
            },
            {
              submissionId: `${format}-original-binding-recovery`,
              found: true,
              effectIds: [`${providerRoundPrefix}1__`],
              outcomes: ["completed"],
            },
          ];
          const redactedJson = (value: unknown): string =>
            (JSON.stringify(value) ?? "undefined")
              .replaceAll(`synthetic-key-${format}`, "<credential-redacted>")
              .slice(0, 1500);
          const receiptDiagnostic = `provider=${format} scope=${redactedJson({ identity, clientId: "private-user" })} actual=${redactedJson(receipts)} expected=${redactedJson(expectedReceipts)}`;
          expect(receipts, receiptDiagnostic).toEqual(expectedReceipts);
        } finally {
          await journal.close();
        }
      } finally {
        await close(client, application);
        await close(reopenedClient, reopenedApplication);
        await close(mismatchClient, mismatchApplication);
        await close(recoveryClient, recoveryApplication);
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

it("legacy context refuses continuation without recording effects", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-legacy-context-"));
  try {
    const legacyStateDirectory = join(temporary, "legacy", "state");
    const legacyWorkspaceDirectory = join(temporary, "legacy", "workspace");
    mkdirSync(legacyStateDirectory, { recursive: true, mode: 0o700 });
    mkdirSync(legacyWorkspaceDirectory, { recursive: true, mode: 0o700 });
    const legacyRequests: CapturedRequest[] = [];
    const legacyProvider = providerFor("responses", "legacy-account", legacyRequests);
    let legacyApplication: PrivateRuntimeApplication | undefined;
    let legacyClient: PrivateLocalConnection | undefined;
    let legacyReopenedApplication: PrivateRuntimeApplication | undefined;
    let legacyReopenedClient: PrivateLocalConnection | undefined;
    try {
      legacyApplication = await startPrivateRuntimeApplication({
        stateDirectory: legacyStateDirectory,
        workspaceDirectory: legacyWorkspaceDirectory,
        provider: legacyProvider,
      });
      legacyClient = await connect(legacyApplication);
      const beforeLegacySubmission = object(await rpc(legacyClient, "client.runtime.open", {}));
      const legacyIdentity = historyIdentity(beforeLegacySubmission);
      const legacyProfileId = object(beforeLegacySubmission["profile"])["id"];
      if (typeof legacyProfileId !== "string") throw new Error("legacy profile id was missing");
      await close(legacyClient, legacyApplication);
      legacyClient = undefined;
      legacyApplication = undefined;

      const journal = await openJournal(join(legacyStateDirectory, "journal.sqlite"));
      let legacySubmission: Awaited<ReturnType<typeof journal.admit>> | undefined;
      try {
        legacySubmission = await journal.admit({
          scope: {
            identity: legacyIdentity,
            clientId: "private-user",
            submissionId: "legacy-display-only",
          },
          payload: { profileId: legacyProfileId, message: { text: "old user message" } },
        });
      } finally {
        await journal.close();
      }
      if (!legacySubmission) throw new Error("legacy display-only admission was not recorded");
      const views = openSessionViewStore({
        stateDirectory: legacyStateDirectory,
        workspaceDirectory: legacyWorkspaceDirectory,
      });
      expect(
        views.saveSessionView({
          identity: legacyIdentity,
          clientId: "private-user",
          submissionId: "legacy-display-only",
          profileId: legacyProfileId,
          sequence: legacySubmission.sequence,
          status: "completed",
          text: "old display-only answer",
          journal: legacySubmission.submission,
        }),
      ).toBe("saved");

      legacyReopenedApplication = await startPrivateRuntimeApplication({
        stateDirectory: legacyStateDirectory,
        workspaceDirectory: legacyWorkspaceDirectory,
        provider: legacyProvider,
      });
      legacyReopenedClient = await connect(legacyReopenedApplication);
      const legacySession = object(await rpc(legacyReopenedClient, "client.runtime.open", {}));
      expect(legacyRequests).toHaveLength(0);
      await rpc(legacyReopenedClient, "client.session.submit", {
        sequenceId: "legacy-context-refusal",
        payload: { text: "new user message" },
        selectionRevision: legacySession["selectionRevision"],
      });
      expect(legacyRequests).toHaveLength(0);
      const legacySnapshot = object(await rpc(legacyReopenedClient, "client.runtime.open", {}));
      const legacyTranscript = legacySnapshot["transcript"];
      if (!Array.isArray(legacyTranscript)) throw new Error("legacy transcript was missing");
      expect(object(legacyTranscript[0])["content"]).toBe("old display-only answer");
      expect(object(legacyTranscript.at(-1))["content"]).toContain("start a new session");
      await close(legacyReopenedClient, legacyReopenedApplication);
      legacyReopenedClient = undefined;
      legacyReopenedApplication = undefined;

      const reopenedJournal = await openJournal(join(legacyStateDirectory, "journal.sqlite"));
      try {
        expect(
          await reopenedJournal.readSubmission({
            identity: legacyIdentity,
            clientId: "private-user",
            submissionId: "legacy-context-refusal",
          }),
        ).toMatchObject({ effects: [] });
      } finally {
        await reopenedJournal.close();
      }
    } finally {
      await close(legacyClient, legacyApplication);
      await close(legacyReopenedClient, legacyReopenedApplication);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("oversized saved context refuses continuation without truncation", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-capacity-context-"));
  try {
    const capacityStateDirectory = join(temporary, "capacity", "state");
    const capacityWorkspaceDirectory = join(temporary, "capacity", "workspace");
    mkdirSync(capacityStateDirectory, { recursive: true, mode: 0o700 });
    mkdirSync(capacityWorkspaceDirectory, { recursive: true, mode: 0o700 });
    const capacityRequests: CapturedRequest[] = [];
    const capacityProvider: PrivateRuntimeProvider = {
      label: "Synthetic capacity Responses",
      credentialReference: "credential-capacity",
      modelReference: "model-capacity",
      selection: {
        accountId: "capacity-account",
        apiKey: "capacity-synthetic-key",
        model: "capacity-model",
      },
      fetcher: async (input, init) => {
        if (typeof init?.body !== "string")
          throw new Error("provider request body was not serialized");
        capacityRequests.push({
          url: input instanceof URL ? input.href : typeof input === "string" ? input : input.url,
          body: object(JSON.parse(init.body) as unknown),
        });
        if (capacityRequests.length > 1)
          throw new Error("oversized context must be refused before provider dispatch");
        return response(responsesOpaqueReply("capacity-response", "x".repeat(1_047_800)));
      },
    };
    let capacityApplication: PrivateRuntimeApplication | undefined;
    let capacityClient: PrivateLocalConnection | undefined;
    let capacityReopenedApplication: PrivateRuntimeApplication | undefined;
    let capacityReopenedClient: PrivateLocalConnection | undefined;
    try {
      capacityApplication = await startPrivateRuntimeApplication({
        stateDirectory: capacityStateDirectory,
        workspaceDirectory: capacityWorkspaceDirectory,
        provider: capacityProvider,
      });
      capacityClient = await connect(capacityApplication);
      const capacitySession = object(await rpc(capacityClient, "client.runtime.open", {}));
      const capacityIdentity = historyIdentity(capacitySession);
      await rpc(capacityClient, "client.session.submit", {
        sequenceId: "capacity-seed",
        payload: { text: "store the original opaque provider context" },
        selectionRevision: capacitySession["selectionRevision"],
      });
      expect(capacityRequests).toHaveLength(1);
      await close(capacityClient, capacityApplication);
      capacityClient = undefined;
      capacityApplication = undefined;

      capacityReopenedApplication = await startPrivateRuntimeApplication({
        stateDirectory: capacityStateDirectory,
        workspaceDirectory: capacityWorkspaceDirectory,
        provider: capacityProvider,
      });
      capacityReopenedClient = await connect(capacityReopenedApplication);
      const capacityReopened = object(await rpc(capacityReopenedClient, "client.runtime.open", {}));
      expect(capacityRequests).toHaveLength(1);
      await rpc(capacityReopenedClient, "client.session.submit", {
        sequenceId: "capacity-refusal",
        payload: { text: "do not truncate the original provider context" },
        selectionRevision: capacityReopened["selectionRevision"],
      });
      expect(capacityRequests).toHaveLength(1);
      const capacitySnapshot = object(await rpc(capacityReopenedClient, "client.runtime.open", {}));
      const capacityTranscript = capacitySnapshot["transcript"];
      if (!Array.isArray(capacityTranscript))
        throw new Error("capacity refusal transcript was missing");
      expect(object(capacityTranscript.at(-1))["content"]).toContain("start a new session");
      await close(capacityReopenedClient, capacityReopenedApplication);
      capacityReopenedClient = undefined;
      capacityReopenedApplication = undefined;

      const capacityJournal = await openJournal(join(capacityStateDirectory, "journal.sqlite"));
      try {
        const seed = await capacityJournal.readSubmission({
          identity: capacityIdentity,
          clientId: "private-user",
          submissionId: "capacity-seed",
        });
        const refused = await capacityJournal.readSubmission({
          identity: capacityIdentity,
          clientId: "private-user",
          submissionId: "capacity-refusal",
        });
        expect(seed?.effects).toMatchObject([
          { effectId: "__sypi_file_loop_provider_round_1__", outcome: "completed" },
        ]);
        expect(refused?.effects).toEqual([]);
      } finally {
        await capacityJournal.close();
      }
    } finally {
      await close(capacityClient, capacityApplication);
      await close(capacityReopenedClient, capacityReopenedApplication);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("bounds provider and journal intent frames before recording effects", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-request-capacity-"));
  const accountId = "capacity-boundary-account";
  const model = "capacity-boundary-model";
  const apiKey = "capacity-boundary-key";

  interface NearLimitBoundary {
    readonly allowedBody: ControlObject;
    readonly allowedProviderBytes: number;
    readonly allowedIntentBytes: number;
    readonly refusedProviderBytes: number;
    readonly refusedIntentBytes: number;
    readonly allowedPayloadLength: number;
    readonly refusedPayloadLength: number;
  }

  const createCapacityProvider = (
    requests: CapturedRequest[],
    onRequest: (body: ControlObject, count: number) => Response,
  ): PrivateRuntimeProvider => ({
    label: "Synthetic request-capacity Responses",
    credentialReference: "credential-capacity-boundary",
    modelReference: "model-capacity-boundary",
    selection: { accountId, apiKey, model },
    fetcher: async (input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
      const body = object(JSON.parse(init.body) as unknown);
      requests.push({
        url: input instanceof URL ? input.href : typeof input === "string" ? input : input.url,
        body,
      });
      return onRequest(body, requests.length);
    },
  });
  const paths = (name: string) => {
    const stateDirectory = join(temporary, name, "state");
    const workspaceDirectory = join(temporary, name, "workspace");
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    mkdirSync(workspaceDirectory, { recursive: true, mode: 0o700 });
    return { stateDirectory, workspaceDirectory };
  };
  const inspectSession = async (
    stateDirectory: string,
    workspaceDirectory: string,
    provider: PrivateRuntimeProvider,
  ) => {
    let application: PrivateRuntimeApplication | undefined;
    let client: PrivateLocalConnection | undefined;
    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
      });
      client = await connect(application);
      const snapshot = object(await rpc(client, "client.runtime.open", {}));
      const profileId = object(snapshot["profile"])["id"];
      if (typeof profileId !== "string") throw new Error("capacity fixture profile is missing");
      return { identity: historyIdentity(snapshot), profileId };
    } finally {
      await close(client, application);
    }
  };
  const submitMessage = async (
    stateDirectory: string,
    workspaceDirectory: string,
    provider: PrivateRuntimeProvider,
    sequenceId: string,
    text: string,
  ) => {
    let application: PrivateRuntimeApplication | undefined;
    let client: PrivateLocalConnection | undefined;
    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
      });
      client = await connect(application);
      const before = object(await rpc(client, "client.runtime.open", {}));
      const identity = historyIdentity(before);
      await rpc(client, "client.session.submit", {
        sequenceId,
        payload: { text },
        selectionRevision: before["selectionRevision"],
      });
      return {
        identity,
        snapshot: object(await rpc(client, "client.runtime.open", {})),
      };
    } finally {
      await close(client, application);
    }
  };
  const seedSubmission = async (
    journal: Awaited<ReturnType<typeof openJournal>>,
    identity: EventHistoryIdentity,
    profileId: string,
    submissionId: string,
    text: string,
    opaquePayload?: string,
  ): Promise<void> => {
    const scope = { identity, clientId: "private-user", submissionId };
    const admission = await journal.admit({
      scope,
      payload: { profileId, message: { text } },
    });
    if (!admission.created) throw new Error("capacity history fixture was not newly admitted");
    await journal.conversation.appendRecord({
      ...scope,
      profileId,
      recordId: "user",
      kind: "user-message",
      content: { text },
    });
    await journal.conversation.appendRecord({
      ...scope,
      profileId,
      recordId: "assistant",
      kind: "assistant-message",
      content: { text: "saved provider context" },
      provider: {
        providerId: "openai-responses",
        accountBindingId: accountId,
        ...(opaquePayload === undefined
          ? {}
          : {
              opaque: [{ type: "provider_opaque_input", payload: opaquePayload }],
            }),
      },
    });
    if (!(await journal.conversation.completeSubmission({ ...scope, profileId }))) {
      throw new Error("capacity history fixture did not complete");
    }
  };
  const makeNearLimitProvider = (
    requests: CapturedRequest[],
    refuseFollowup: boolean,
    boundary: { value?: NearLimitBoundary },
  ) =>
    createCapacityProvider(requests, (firstBody, count) => {
      if (count === 1) {
        const responseId = "capacity-seed-response";
        const bodyForPayload = (payload: string): ControlObject => ({
          ...firstBody,
          input: [
            { role: "user", content: "capacity seed" },
            {
              id: `${responseId}-opaque`,
              type: "provider_opaque_input",
              payload,
            },
            { role: "user", content: "capacity probe" },
          ],
        });
        const intentForBody = (body: ControlObject): ControlObject => ({
          kind: "responses-file-turn",
          phase: "loop-round",
          accountId,
          model,
          body: Object.fromEntries(
            Object.entries(body).filter(([key]) => key !== "model" && key !== "stream"),
          ) as ControlObject,
        });
        const baseBody = bodyForPayload("");
        const baseIntent = intentForBody(baseBody);
        const intentOverhead = frameByteLength(baseIntent) - frameByteLength(baseBody);
        if (intentOverhead <= 16) {
          throw new Error("provider intent fixture did not exceed provider-frame overhead");
        }
        const margin = 16;
        const allowedPayloadLength = MAX_CONTROL_FRAME_BYTES - frameByteLength(baseIntent) - margin;
        if (allowedPayloadLength <= 0)
          throw new Error("near-limit fixture had no payload capacity");
        const refusedPayloadLength = allowedPayloadLength + margin + 1;
        const allowedBody = bodyForPayload("x".repeat(allowedPayloadLength));
        const refusedBody = bodyForPayload("x".repeat(refusedPayloadLength));
        const allowedIntent = intentForBody(allowedBody);
        const refusedIntent = intentForBody(refusedBody);
        const sizes = {
          allowedBody: frameByteLength(allowedBody),
          allowedIntent: frameByteLength(allowedIntent),
          refusedBody: frameByteLength(refusedBody),
          refusedIntent: frameByteLength(refusedIntent),
        };
        if (
          sizes.allowedBody > MAX_CONTROL_FRAME_BYTES ||
          sizes.allowedIntent > MAX_CONTROL_FRAME_BYTES ||
          sizes.refusedBody > MAX_CONTROL_FRAME_BYTES ||
          sizes.refusedIntent <= MAX_CONTROL_FRAME_BYTES
        ) {
          throw new Error("capacity fixture did not isolate journal-intent envelope overhead");
        }
        boundary.value = {
          allowedBody,
          allowedProviderBytes: sizes.allowedBody,
          allowedIntentBytes: sizes.allowedIntent,
          refusedProviderBytes: sizes.refusedBody,
          refusedIntentBytes: sizes.refusedIntent,
          allowedPayloadLength,
          refusedPayloadLength,
        };
        return response(
          responsesOpaqueReply(
            responseId,
            "x".repeat(refuseFollowup ? refusedPayloadLength : allowedPayloadLength),
          ),
        );
      }
      return response(responsesReply("capacity-probe-response", "bounded request accepted"));
    });

  try {
    const runNearLimit = async (name: string, refuseFollowup: boolean) => {
      const location = paths(name);
      const requests: CapturedRequest[] = [];
      const boundary: { value?: NearLimitBoundary } = {};
      const provider = makeNearLimitProvider(requests, refuseFollowup, boundary);
      let application: PrivateRuntimeApplication | undefined;
      let client: PrivateLocalConnection | undefined;
      let identity: EventHistoryIdentity | undefined;
      try {
        application = await startPrivateRuntimeApplication({
          ...location,
          provider,
        });
        client = await connect(application);
        const seedSession = object(await rpc(client, "client.runtime.open", {}));
        identity = historyIdentity(seedSession);
        await rpc(client, "client.session.submit", {
          sequenceId: `${name}-seed`,
          payload: { text: "capacity seed" },
          selectionRevision: seedSession["selectionRevision"],
        });
        expect(requests).toHaveLength(1);
        const probeSession = object(await rpc(client, "client.runtime.open", {}));
        await rpc(client, "client.session.submit", {
          sequenceId: `${name}-probe`,
          payload: { text: "capacity probe" },
          selectionRevision: probeSession["selectionRevision"],
        });
        const snapshot = object(await rpc(client, "client.runtime.open", {}));
        const transcript = snapshot["transcript"];
        if (!Array.isArray(transcript)) throw new Error("capacity transcript was missing");
        const lastMessage = object(transcript.at(-1))["content"];
        expect(requests).toHaveLength(refuseFollowup ? 1 : 2);
        const actualBody = requests[1]?.body;
        expect(actualBody).toEqual(refuseFollowup ? undefined : boundary.value?.allowedBody);
        expect(actualBody === undefined ? undefined : frameByteLength(actualBody)).toBe(
          refuseFollowup ? undefined : boundary.value?.allowedProviderBytes,
        );
        expect(lastMessage).toContain(
          refuseFollowup ? "start a new session" : "bounded request accepted",
        );
      } finally {
        await close(client, application);
      }
      if (!identity || !boundary.value) throw new Error("capacity run omitted its actual fixtures");
      const seedReceipt = await readJournalSubmission(
        location.stateDirectory,
        identity,
        `${name}-seed`,
      );
      expect(seedReceipt?.effects).toMatchObject([
        { effectId: "__sypi_file_loop_provider_round_1__", outcome: "completed" },
      ]);
      const probeReceipt = await readJournalSubmission(
        location.stateDirectory,
        identity,
        `${name}-probe`,
      );
      expect(probeReceipt?.effects.map(({ effectId, outcome }) => ({ effectId, outcome }))).toEqual(
        refuseFollowup
          ? []
          : [{ effectId: "__sypi_file_loop_provider_round_1__", outcome: "completed" }],
      );
      expect(boundary.value.allowedIntentBytes).toBeLessThanOrEqual(MAX_CONTROL_FRAME_BYTES);
      expect(boundary.value.refusedProviderBytes).toBeLessThanOrEqual(MAX_CONTROL_FRAME_BYTES);
      expect(boundary.value.refusedIntentBytes).toBe(MAX_CONTROL_FRAME_BYTES + 1);
      expect(boundary.value.allowedPayloadLength).toBeGreaterThan(0);
      expect(boundary.value.refusedPayloadLength).toBeGreaterThan(
        boundary.value.allowedPayloadLength,
      );
    };

    await runNearLimit("near-limit-allowed", false);
    await runNearLimit("near-limit-refused", true);

    const recordPaths = paths("record-limit");
    const recordRequests: CapturedRequest[] = [];
    const recordProvider = createCapacityProvider(recordRequests, () =>
      response(responsesReply("unexpected-record-request", "permitted control")),
    );
    const recordSession = await inspectSession(
      recordPaths.stateDirectory,
      recordPaths.workspaceDirectory,
      recordProvider,
    );
    const recordJournal = await openJournal(join(recordPaths.stateDirectory, "journal.sqlite"));
    try {
      for (let index = 0; index < 64; index++) {
        await seedSubmission(
          recordJournal,
          recordSession.identity,
          recordSession.profileId,
          `record-limit-seed-${index}`,
          `prior user ${index}`,
        );
      }
    } finally {
      await recordJournal.close();
    }
    const refused = await submitMessage(
      recordPaths.stateDirectory,
      recordPaths.workspaceDirectory,
      recordProvider,
      "record-limit-refused",
      "the 129th saved conversation record",
    );
    expect(recordRequests).toHaveLength(0);
    const transcript = refused.snapshot["transcript"];
    if (!Array.isArray(transcript)) throw new Error("record-limit transcript was missing");
    expect(object(transcript.at(-1))["content"]).toContain("start a new session");
    expect(
      (
        await readJournalSubmission(
          recordPaths.stateDirectory,
          recordSession.identity,
          "record-limit-refused",
        )
      )?.effects,
    ).toEqual([]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
