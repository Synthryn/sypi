import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { object, result } from "../../../helpers/service-provider-rpc.ts";
import { createHash, randomUUID } from "node:crypto";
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
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

interface CapturedRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly redirect: RequestInit["redirect"];
  readonly headers: Headers;
  readonly body: ControlObject;
}

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function revision(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function requestChunk(choice: ControlObject, id: string): ControlObject {
  return {
    id,
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "provider-reported-model",
    choices: [choice],
  };
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return {
    url: requestUrl(input),
    method: init.method,
    redirect: init.redirect,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime projection omitted the active execution");
  }
  return object(object(submissions.at(-1))["execution"]);
}

function terminalFor(client: PrivateLocalConnection, submissionId: string): Promise<ControlObject> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("timed out waiting for the private runtime terminal event"));
    }, 8_000);
    unsubscribe = client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (
        envelope.kind !== "notification" ||
        envelope.method !== "runtime.session.terminal" ||
        object(envelope.params)["submissionId"] !== submissionId
      ) {
        return;
      }
      clearTimeout(timer);
      unsubscribe?.();
      resolve(object(envelope.params));
    });
  });
}

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `together-service-${randomUUID()}`, params)),
  );
}

it("together service preserves selected identity and bounded tool output", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-together-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, "allowed", "notes.txt");
  const initialText = "synthetic private Together workspace\n";
  const replacementText = "the ungranted edit must not run\n";
  writeFileSync(file, initialText);

  const apiKey = "synthetic-together-key";
  const accountId = "together-account-1";
  const selectedModel = "synthetic-together-model";
  const requests: CapturedRequest[] = [];
  let requestCount = 0;
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    requestCount++;
    if (requestCount === 1) {
      return new Response(
        [
          event(
            requestChunk(
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "together-read-call",
                      type: "function",
                      function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
                    },
                    {
                      index: 1,
                      id: "together-edit-call",
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          path: "allowed/notes.txt",
                          expectedRevision: revision(initialText),
                          replacement: replacementText,
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
              "together-tools",
            ),
          ),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    if (requestCount === 2) {
      return new Response(
        [
          event(
            requestChunk(
              {
                index: 0,
                delta: { content: "The note was read; the ungranted edit was refused." },
                finish_reason: "stop",
              },
              "together-final",
            ),
          ),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    if (requestCount === 3) {
      return new Response(
        event(
          requestChunk(
            {
              index: 0,
              delta: { content: "partial output without a terminal marker" },
              finish_reason: null,
            },
            "together-unknown",
          ),
        ),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    throw new Error("private Together service issued an unexpected provider request");
  };
  const selection = { accountId, apiKey, model: selectedModel };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "together",
    label: "Synthetic Together",
    credentialReference: "together-credential",
    modelReference: "together-model",
    selection,
    fetcher: selectedFetcher,
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let testFailure: unknown;
  let failed = false;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "workspace-read", directory: "allowed", operations: ["read"] }],
    });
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
    executionOf(opened);
    Reflect.set(provider, "kind", "responses");
    Reflect.set(provider, "service", "openai");
    Reflect.set(provider, "fetcher", async () => {
      throw new Error("mutated private provider was used");
    });
    Reflect.set(selection, "accountId", "mutated-account");
    Reflect.set(selection, "apiKey", "mutated-key");
    Reflect.set(selection, "model", "mutated-model");

    const override = await rpc(client, "client.session.submit", {
      sequenceId: "together-untrusted-override",
      payload: { text: "attempt to replace the private Together provider" },
      selectionRevision: opened["selectionRevision"],
      provider: "openai",
      accountId: "caller-account",
    });
    expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requestCount).toBe(0);

    const successfulSubmissionId = "together-permitted-tool-turn";
    const successfulTerminal = terminalFor(client, successfulSubmissionId);
    void successfulTerminal.catch(() => undefined);
    const successfulSubmit = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "together-success-submit", {
        sequenceId: successfulSubmissionId,
        payload: { text: "Read the note and try the denied edit." },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    expect(result(parseRpcEnvelope(successfulSubmit))).toMatchObject({ status: "admitted" });
    const successful = await successfulTerminal;
    expect(successful).toMatchObject({
      submissionId: successfulSubmissionId,
      status: "completed",
      text: "The note was read; the ungranted edit was refused.",
    });
    expect(requestCount).toBe(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.together.ai/v1/chat/completions",
      "https://api.together.ai/v1/chat/completions",
    ]);
    expect(requests.map(({ method, redirect }) => ({ method, redirect }))).toEqual([
      { method: "POST", redirect: "manual" },
      { method: "POST", redirect: "manual" },
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${apiKey}`,
      `Bearer ${apiKey}`,
    ]);
    expect(requests.map(({ body }) => body["model"])).toEqual([selectedModel, selectedModel]);
    expect(requests).toHaveLength(2);
    expect(requests.every(({ body }) => !Object.hasOwn(body, "stream_options"))).toBe(true);
    expect(requests.every(({ body }) => !JSON.stringify(body).includes(apiKey))).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(initialText);

    const tools = requests[0]?.body["tools"];
    if (!Array.isArray(tools)) throw new Error("private Together request omitted its tools");
    expect(object(object(tools[0])["function"])).not.toHaveProperty("strict");
    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation)) throw new Error("Together continuation omitted history");
    expect(continuation).toHaveLength(5);
    expect(object(continuation[2])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "together-read-call", function: { name: "read" } },
        { id: "together-edit-call", function: { name: "edit" } },
      ],
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: initialText,
    });
    expect(JSON.parse(object(continuation[4])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const successfulSnapshot = object(successful["snapshot"]);
    expect(successfulSnapshot["transcript"]).toContainEqual(
      expect.objectContaining({
        status: "completed",
        content: "The note was read; the ungranted edit was refused.",
      }),
    );

    const journalPath = join(stateDirectory, "journal.sqlite");
    const journal = await openJournal(journalPath);
    let identity: ControlObject;
    let profileId: string;
    let successCut: Awaited<ReturnType<typeof journal.conversation.readRequestCut>>;
    try {
      const successfulFrame = successfulSnapshot["frame"];
      if (typeof successfulFrame !== "string") {
        throw new Error("successful terminal projection omitted its frame");
      }
      identity = object(
        object(parseControlFrame(new TextEncoder().encode(successfulFrame)).value)["identity"],
      );
      const profile = object(successfulSnapshot["profile"]);
      if (typeof profile["id"] !== "string") throw new Error("terminal omitted its profile id");
      profileId = profile["id"];
      const scope = {
        identity: identity as unknown as {
          readonly runtimeId: string;
          readonly historyId: string;
          readonly sessionId: string;
        },
        clientId: "private-user",
        submissionId: successfulSubmissionId,
      };
      successCut = await journal.conversation.readRequestCut(
        { ...scope, profileId },
        "__sypi_chat_completions_file_loop_round_2__",
      );
    } finally {
      await journal.close();
    }
    expect(successCut).toMatchObject({
      providerId: "together-chat-completions",
      accountBindingId: accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "together-chat-completions",
            accountBindingId: accountId,
          },
        },
        { kind: "tool-result", effectId: "together-read-call" },
        { kind: "tool-result", effectId: "together-edit-call" },
      ],
    });

    const afterSuccess = object(result(await rpc(client, "client.runtime.open", {})));
    executionOf(afterSuccess);

    const unknownSubmissionId = "together-unknown-outcome";
    const unknownTerminal = terminalFor(client, unknownSubmissionId);
    void unknownTerminal.catch(() => undefined);
    const unknownSubmit = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "together-unknown-submit", {
        sequenceId: unknownSubmissionId,
        payload: { text: "A request whose terminal response is missing." },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    expect(result(parseRpcEnvelope(unknownSubmit))).toMatchObject({ status: "admitted" });
    const unknown = await unknownTerminal;
    expect(unknown).toMatchObject({
      submissionId: unknownSubmissionId,
      status: "failed",
    });
    expect(requestCount).toBe(3);
    expect(requests[2]?.body["model"]).toBe(selectedModel);
    expect(requests[2]?.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(JSON.stringify(requests[2]?.body)).not.toContain(apiKey);
    const unknownMessages = requests[2]?.body["messages"];
    if (!Array.isArray(unknownMessages)) throw new Error("later Together request omitted history");
    expect(object(unknownMessages[2])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "together-read-call", function: { name: "read" } },
        { id: "together-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(unknownMessages[3])).toMatchObject({
      role: "tool",
      tool_call_id: "together-read-call",
    });
    expect(object(unknownMessages[4])).toMatchObject({
      role: "tool",
      tool_call_id: "together-edit-call",
    });
    expect(unknown["snapshot"]).toMatchObject({
      transcript: expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          content: "Operation outcome unknown. No automatic replay was attempted.",
        }),
      ]),
    });
    expect(readFileSync(file, "utf8")).toBe(initialText);

    const unknownSnapshot = object(unknown["snapshot"]);
    const unknownFrame = unknownSnapshot["frame"];
    if (typeof unknownFrame !== "string")
      throw new Error("unknown terminal projection omitted frame");
    const unknownProjection = object(
      parseControlFrame(new TextEncoder().encode(unknownFrame)).value,
    );
    const unknownIdentity = object(unknownProjection["identity"]);
    const profile = object(unknownSnapshot["profile"]);
    if (typeof profile["id"] !== "string") throw new Error("unknown terminal omitted profile id");
    const unknownJournal = await openJournal(journalPath);
    let unknownReceipt: Awaited<ReturnType<typeof unknownJournal.readSubmission>>;
    try {
      const scope = {
        identity: unknownIdentity as unknown as {
          readonly runtimeId: string;
          readonly historyId: string;
          readonly sessionId: string;
        },
        clientId: "private-user",
        submissionId: unknownSubmissionId,
      };
      unknownReceipt = await unknownJournal.readSubmission(scope);
      const unknownCut = await unknownJournal.conversation.readRequestCut(
        { ...scope, profileId: profile["id"] },
        "__sypi_chat_completions_file_loop_round_1__",
      );
      expect(unknownCut).toMatchObject({
        providerId: "together-chat-completions",
        accountBindingId: accountId,
      });
    } finally {
      await unknownJournal.close();
    }
    expect(unknownReceipt?.recovery).toBe("outcome-unknown");
    expect(unknownReceipt?.effects).toEqual([
      expect.objectContaining({
        effectId: "__sypi_chat_completions_file_loop_round_1__",
        outcome: null,
      }),
    ]);

    const beforeStaleReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const staleDuplicate = await rpc(client, "client.session.submit", {
      sequenceId: unknownSubmissionId,
      payload: { text: "A request whose terminal response is missing." },
      selectionRevision: opened["selectionRevision"],
    });
    expect(staleDuplicate).toMatchObject({ kind: "response", result: { status: "admitted" } });
    expect(requestCount).toBe(3);
    expect(readFileSync(file, "utf8")).toBe(initialText);
    const afterStaleReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterStaleReplay["frame"]).toBe(beforeStaleReplay["frame"]);

    const freshReplay = await rpc(client, "client.session.submit", {
      sequenceId: unknownSubmissionId,
      payload: { text: "A request whose terminal response is missing." },
      selectionRevision: afterStaleReplay["selectionRevision"],
    });
    expect(result(freshReplay)).toMatchObject({ status: "admitted" });
    expect(requestCount).toBe(3);
    const afterFreshReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterFreshReplay["frame"]).toBe(afterStaleReplay["frame"]);
    expect(readFileSync(file, "utf8")).toBe(initialText);

    const replayJournal = await openJournal(journalPath);
    try {
      expect(
        await replayJournal.readSubmission({
          identity: unknownIdentity as unknown as {
            readonly runtimeId: string;
            readonly historyId: string;
            readonly sessionId: string;
          },
          clientId: "private-user",
          submissionId: unknownSubmissionId,
        }),
      ).toEqual(unknownReceipt);
    } finally {
      await replayJournal.close();
    }
  } catch (error) {
    failed = true;
    testFailure = error;
  }

  const cleanupFailures: unknown[] = [];
  if (client) {
    try {
      await client.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }
  if (application) {
    try {
      await application.waitForActiveDispatches();
    } catch (error) {
      cleanupFailures.push(error);
    }
    try {
      await application.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }
  if (cleanupFailures.length === 0) {
    try {
      rmSync(temporary, { recursive: true });
    } catch (error) {
      cleanupFailures.push(error);
    }
  }
  if (cleanupFailures.length > 0) {
    const failures = failed ? [testFailure, ...cleanupFailures] : cleanupFailures;
    throw new AggregateError(failures, `private Together cleanup was uncertain at ${temporary}`);
  }
  if (failed) throw testFailure;
}, 15_000);
