import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { object, result } from "../../../helpers/service-provider-rpc.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  openJournal,
  type JournalScope,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const selectedAccount = "xai-private-account";
const selectedApiKey = "xai-private-key";
const selectedModel = "xai-private-model";
const message = "Read the file and attempt an edit.";
let nextRequestId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `xai-service-${++nextRequestId}`, params)),
  );
}

function executionFrom(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const state = object(projection["state"]);
  const submissions = state["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted a ready execution");
  }
  return object(object(submissions.at(-1))["execution"]);
}

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

function notification(client: PrivateLocalConnection): Promise<Notification> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("timed out waiting for runtime.session.terminal"));
    }, 4_000);
    unsubscribe = client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind !== "notification" || parsed.method !== "runtime.session.terminal") return;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(parsed);
    });
  });
}

function functionCall(itemId: string, callId: string, name: string, args: string): ControlObject {
  return { id: itemId, type: "function_call", call_id: callId, name, arguments: args };
}

function messageItem(itemId: string, text: string): ControlObject {
  return {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
}

function xaiResponse(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
    if (item["type"] === "message" && Array.isArray(item["content"])) {
      for (const [contentIndex, part] of item["content"].entries()) {
        const content = object(part);
        if (content["type"] !== "output_text" || typeof content["text"] !== "string") continue;
        events.push({
          type: "response.output_text.delta",
          response_id: responseId,
          item_id: item["id"],
          output_index: outputIndex,
          content_index: contentIndex,
          delta: content["text"],
        });
        events.push({
          type: "response.output_text.done",
          response_id: responseId,
          item_id: item["id"],
          output_index: outputIndex,
          content_index: contentIndex,
          text: content["text"],
        });
      }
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
    response: { id: responseId, status: "completed", output: [...output] },
  });
  return new Response(
    events
      .map((event) => {
        const type = event["type"];
        if (typeof type !== "string") throw new Error("xAI event omitted its type");
        return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
      })
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function unknownXaiEof(responseId: string): Response {
  const item = messageItem("xai-unknown-message", "Partial answer");
  const events: ControlObject[] = [
    { type: "response.output_item.added", response_id: responseId, output_index: 0, item },
    {
      type: "response.output_text.delta",
      response_id: responseId,
      item_id: item["id"],
      output_index: 0,
      content_index: 0,
      delta: "Partial answer",
    },
  ];
  return new Response(
    events
      .map((event) => {
        const type = event["type"];
        if (typeof type !== "string") throw new Error("xAI event omitted its type");
        return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
      })
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function captureRequest(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) {
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return { url, headers: new Headers(init.headers), init, body: object(JSON.parse(init.body)) };
}

function parseResponsesToolOutput(value: ControlValue): ControlValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as ControlObject;
  if (record["type"] !== "function_call_output") return value;
  const output = record["output"];
  if (typeof output !== "string") throw new Error("xAI tool output was not serialized");
  return { ...record, output: parseControlFrame(new TextEncoder().encode(`${output}\n`)).value };
}

function identityFromTerminal(terminal: Notification) {
  const params = object(terminal.params);
  const identity = object(params["identity"]);
  const runtimeId = identity["runtimeId"];
  const historyId = identity["historyId"];
  const sessionId = identity["sessionId"];
  if (
    typeof runtimeId !== "string" ||
    typeof historyId !== "string" ||
    typeof sessionId !== "string"
  ) {
    throw new Error("terminal notification omitted the journal identity");
  }
  return { runtimeId, historyId, sessionId };
}

function scopeFor(terminal: Notification, submissionId: string): JournalScope {
  return {
    identity: identityFromTerminal(terminal),
    clientId: "private-user",
    submissionId,
  };
}

function snapshotFrame(snapshot: ControlObject): ControlValue {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  return parseControlFrame(new TextEncoder().encode(frame)).value;
}

it("private xAI runtime preserves selection streaming receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-xai-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const fileDirectory = join(workspaceDirectory, "allowed");
  const file = join(fileDirectory, "notes.txt");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(fileDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(file, "before\n");

  const mutableSelection = {
    service: "xai" as const,
    accountId: selectedAccount,
    apiKey: selectedApiKey,
    model: selectedModel,
  };
  const expectedRevision = `sha256:${createHash("sha256").update("before\n").digest("hex")}`;
  const firstOutput = [
    messageItem("xai-service-message", "I will read the file."),
    {
      id: "xai-service-reasoning",
      type: "reasoning",
      encrypted_content: "opaque-xai-reasoning",
      provider_extension: { source: "retained" },
    },
    functionCall(
      "xai-service-read-item",
      "xai-service-read",
      "read",
      '{"path":"allowed/notes.txt"}',
    ),
    functionCall(
      "xai-service-edit-item",
      "xai-service-edit",
      "edit",
      JSON.stringify({
        path: "allowed/notes.txt",
        expectedRevision,
        replacement: "must not be written\n",
      }),
    ),
  ];
  const finalText = "Read completed; the edit was denied.";
  const requests: ReturnType<typeof captureRequest>[] = [];
  const rawProvider = {
    kind: "xai-responses" as const,
    label: "xAI private",
    credentialReference: "xai-private-credential",
    modelReference: "xai-private-model-binding",
    selection: mutableSelection,
    fetcher: (async (input, init) => {
      requests.push(captureRequest(input, init));
      if (requests.length === 1) return xaiResponse("xai-service-response-1", firstOutput);
      if (requests.length === 2) {
        return xaiResponse("xai-service-response-2", [messageItem("xai-service-final", finalText)]);
      }
      return unknownXaiEof("xai-service-unknown-response");
    }) satisfies typeof fetch,
  };
  const provider: PrivateRuntimeProvider = rawProvider;
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let journal: OpenJournal | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
    });
    mutableSelection.accountId = "mutated-account";
    mutableSelection.apiKey = "mutated-key";
    mutableSelection.model = "mutated-model";

    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    // File reads require explicit consent; configured grants alone do not supply it.
    await confirmReadConsent(
      stateDirectory,
      workspaceDirectory,
      object(opened["profile"])["id"] as string,
    );
    expect(opened).toMatchObject({
      providerLabel: "xAI private",
      nextDestination: { status: "configured", family: "responses", model: selectedModel },
    });
    executionFrom(opened);

    const terminalPromise = notification(client);
    const submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", "xai-private-submit", {
        sequenceId: "xai-private-sequence",
        payload: { text: message },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: "xai-private-sequence",
      status: "completed",
      text: finalText,
    });
    expect(JSON.stringify(terminal.params)).not.toContain(selectedApiKey);
    expect(result(parseRpcEnvelope(await submissionPromise))).toMatchObject({ status: "admitted" });
    expect(readFileSync(file, "utf8")).toBe("before\n");

    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.x.ai/v1/responses",
      "https://api.x.ai/v1/responses",
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${selectedApiKey}`,
      `Bearer ${selectedApiKey}`,
    ]);
    expect(requests.every(({ init }) => init?.redirect === "manual")).toBe(true);
    expect(requests.map(({ body }) => body["model"])).toEqual([selectedModel, selectedModel]);
    expect(requests.every(({ body }) => body["store"] === false)).toBe(true);
    expect(requests.map(({ body }) => body["include"])).toEqual([
      ["reasoning.encrypted_content"],
      ["reasoning.encrypted_content"],
    ]);
    const tools = requests[0]?.body["tools"];
    expect(Array.isArray(tools)).toBe(true);
    if (!Array.isArray(tools)) throw new Error("private xAI request omitted local tools");
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((tool) => object(tool)["type"] === "function")).toBe(true);
    expect(tools.every((tool) => !Object.hasOwn(object(tool), "strict"))).toBe(true);

    const secondInput = requests[1]?.body["input"];
    if (!Array.isArray(secondInput)) throw new Error("private xAI continuation omitted its input");
    const submission = "xai-private-sequence";
    const receiptScope = scopeFor(terminal, submission);
    const readResult = {
      status: "completed",
      operation: "read",
      text: "before\n",
      revision: expectedRevision,
    };
    const expectedSecondInput: ControlValue[] = [
      { role: "user", content: message },
      ...firstOutput,
      {
        type: "function_call_output",
        call_id: "xai-service-read",
        output: readResult,
      },
      {
        type: "function_call_output",
        call_id: "xai-service-edit",
        output: { status: "denied", reason: "policy" },
      },
    ];
    expect(secondInput.map(parseResponsesToolOutput)).toEqual(expectedSecondInput);

    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const completedReceipt = await journal.readSubmission(receiptScope);
    expect(completedReceipt?.recovery).toBe("completed");
    expect(completedReceipt?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effectId: "__sypi_file_loop_provider_round_1__",
          outcome: "completed",
        }),
        expect.objectContaining({ effectId: "xai-service-read", outcome: "completed" }),
        expect.objectContaining({
          effectId: "__sypi_file_loop_provider_round_2__",
          outcome: "completed",
        }),
      ]),
    );

    const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = snapshotFrame(beforeReplay);
    const beforeSequence = await journal.lastSequence();
    const duplicate = await rpc(client, "client.session.submit", {
      sequenceId: submission,
      payload: { text: message },
      selectionRevision: beforeReplay["selectionRevision"],
    });
    expect(result(duplicate)).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(snapshotFrame(afterReplay)).toEqual(beforeReplayFrame);
    expect(await journal.lastSequence()).toBe(beforeSequence);
    expect(requests).toHaveLength(2);

    const unknownTerminalPromise = notification(client);
    const unknownSubmission = client.sendFrame(
      encodeRpcRequest("client.session.submit", "xai-unknown-submit", {
        sequenceId: "xai-unknown-sequence",
        payload: { text: "Keep this incomplete provider outcome unknown." },
        selectionRevision: afterReplay["selectionRevision"],
      }),
    );
    const unknownTerminal = await unknownTerminalPromise;
    expect(unknownTerminal.params).toMatchObject({
      submissionId: "xai-unknown-sequence",
      status: "failed",
    });
    expect(result(parseRpcEnvelope(await unknownSubmission))).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(3);
    expect(requests[2]?.url).toBe("https://api.x.ai/v1/responses");
    const unknownReceipt = await journal.readSubmission(
      scopeFor(unknownTerminal, "xai-unknown-sequence"),
    );
    expect(unknownReceipt?.recovery).toBe("outcome-unknown");
    expect(unknownReceipt?.effects).toEqual([
      expect.objectContaining({
        effectId: "__sypi_file_loop_provider_round_1__",
        outcome: null,
        recovery: "outcome-unknown",
      }),
    ]);
  } finally {
    await client?.close().catch(() => undefined);
    await journal?.close();
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});
