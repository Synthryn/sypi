import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { openJournal } from "../storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeProvider,
} from "./application.ts";

interface CapturedRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly redirect: RequestInit["redirect"];
  readonly headers: Headers;
  readonly body: ControlObject;
}

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function requestChunk(choice: ControlObject): ControlObject {
  return {
    id: "deepinfra-private-selection",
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
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its projection frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime projection omitted the active execution");
  }
  const execution = object(object(submissions.at(-1))["execution"]);
  return {
    profileId: execution["profileId"],
    runId: execution["runId"],
    generation: execution["generation"],
    configRevision: execution["configRevision"],
  };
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

function result(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return envelope.result;
}

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `deepinfra-service-${randomUUID()}`, params)),
  );
}

it("private deepinfra selection preserves ownership and non-replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-deepinfra-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, "allowed", "notes.txt");
  writeFileSync(file, "synthetic private workspace\n");

  const apiKey = "synthetic-deepinfra-key";
  const selectedModel = "tencent/Hy4-preview";
  const requests: CapturedRequest[] = [];
  let requestCount = 0;
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    requestCount++;
    if (requestCount === 1) {
      return new Response(
        `${event(
          requestChunk({
            index: 0,
            delta: { content: "Synthetic DeepInfra completion." },
            finish_reason: "stop",
          }),
        )}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    if (requestCount === 2) {
      return new Response(
        event(
          requestChunk({
            index: 0,
            delta: { content: "partial output with no terminal marker" },
            finish_reason: null,
          }),
        ),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    throw new Error("private DeepInfra selection issued an unexpected provider request");
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "deepinfra",
    label: "Synthetic DeepInfra",
    credentialReference: "deepinfra-credential",
    modelReference: "deepinfra-model",
    selection: { accountId: "deepinfra-account-1", apiKey, model: selectedModel },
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
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const execution = executionOf(opened);
    const selected = provider.selection;
    Reflect.set(provider, "kind", "responses");
    Reflect.set(provider, "service", "openai");
    Reflect.set(provider, "fetcher", async () => {
      throw new Error("mutated private provider was used");
    });
    Reflect.set(selected, "accountId", "mutated-account");
    Reflect.set(selected, "apiKey", "mutated-key");
    Reflect.set(selected, "model", "mutated-model");

    const override = await rpc(client, "client.session.submit", {
      sequenceId: "deepinfra-override",
      payload: { text: "attempt to replace the private provider" },
      execution,
      provider: "openai",
      accountId: "caller-account",
    });
    expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requestCount).toBe(0);

    const successfulSubmissionId = "deepinfra-independent-success";
    const successfulTerminal = terminalFor(client, successfulSubmissionId);
    void successfulTerminal.catch(() => undefined);
    const successfulSubmit = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "deepinfra-success-submit", {
        sequenceId: successfulSubmissionId,
        payload: { text: "return one completed synthetic text response" },
        execution,
      }),
    );
    expect(result(parseRpcEnvelope(successfulSubmit))).toMatchObject({ status: "admitted" });
    const successful = await successfulTerminal;
    expect(successful).toMatchObject({
      submissionId: successfulSubmissionId,
      status: "completed",
      text: "Synthetic DeepInfra completion.",
    });
    expect(requestCount).toBe(1);
    expect(requests[0]).toMatchObject({
      url: "https://api.deepinfra.com/v1/openai/chat/completions",
      method: "POST",
      redirect: "manual",
      headers: expect.any(Headers),
      body: { model: selectedModel, stream: true },
    });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(requests[0]?.body).not.toHaveProperty("stream_options");
    expect(readFileSync(file, "utf8")).toBe("synthetic private workspace\n");

    const afterSuccessfulTurn = object(result(await rpc(client, "client.runtime.open", {})));
    const unknownExecution = executionOf(afterSuccessfulTurn);
    const offeredUnknownExecution = { ...unknownExecution };
    const submissionId = "deepinfra-unknown-selection";
    const terminal = terminalFor(client, submissionId);
    void terminal.catch(() => undefined);
    const submitted = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "deepinfra-submit", {
        sequenceId: submissionId,
        payload: { text: "complete a private DeepInfra request" },
        execution: unknownExecution,
      }),
    );
    expect(result(parseRpcEnvelope(submitted))).toMatchObject({ status: "admitted" });
    const ended = await terminal;
    expect(ended).toMatchObject({ submissionId, status: "failed" });
    expect(requestCount).toBe(2);
    expect(requests[1]).toMatchObject({
      url: "https://api.deepinfra.com/v1/openai/chat/completions",
      method: "POST",
      redirect: "manual",
      headers: expect.any(Headers),
      body: { model: selectedModel, stream: true },
    });
    expect(requests[1]?.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(JSON.stringify(requests[1]?.body)).not.toContain(apiKey);
    expect(requests[1]?.body).not.toHaveProperty("stream_options");

    const terminalSnapshot = object(ended["snapshot"]);
    const terminalFrame = terminalSnapshot["frame"];
    if (typeof terminalFrame !== "string") throw new Error("terminal projection omitted its frame");
    const terminalProjection = object(
      parseControlFrame(new TextEncoder().encode(terminalFrame)).value,
    );
    const terminalIdentity = object(terminalProjection["identity"]);
    expect(terminalSnapshot["transcript"]).toContainEqual(
      expect.objectContaining({
        status: "failed",
        content: "Operation outcome unknown. No automatic replay was attempted.",
      }),
    );

    const journalPath = join(stateDirectory, "journal.sqlite");
    const journal = await openJournal(journalPath);
    let firstReceipt: Awaited<ReturnType<typeof journal.readSubmission>>;
    let providerCut: Awaited<ReturnType<typeof journal.conversation.readRequestCut>>;
    try {
      const scope = {
        identity: terminalIdentity as unknown as {
          readonly runtimeId: string;
          readonly historyId: string;
          readonly sessionId: string;
        },
        clientId: "private-user",
        submissionId,
      };
      firstReceipt = await journal.readSubmission(scope);
      providerCut = await journal.conversation.readRequestCut(
        { ...scope, profileId: execution["profileId"] as string },
        "__sypi_chat_completions_file_loop_round_1__",
      );
    } finally {
      await journal.close();
    }
    expect(firstReceipt?.recovery).toBe("outcome-unknown");
    expect(firstReceipt?.effects).toEqual([
      expect.objectContaining({
        effectId: "__sypi_chat_completions_file_loop_round_1__",
        outcome: null,
      }),
    ]);
    expect(providerCut).toMatchObject({
      providerId: "deepinfra-chat-completions",
      accountBindingId: "deepinfra-account-1",
    });

    const beforeDuplicate = object(result(await rpc(client, "client.runtime.open", {})));
    const duplicate = await rpc(client, "client.session.submit", {
      sequenceId: submissionId,
      payload: { text: "complete a private DeepInfra request" },
      execution: offeredUnknownExecution,
    });
    expect(duplicate).toMatchObject({ kind: "response", error: { code: -32008 } });
    expect(requestCount).toBe(2);
    expect(readFileSync(file, "utf8")).toBe("synthetic private workspace\n");
    const afterStaleDuplicate = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterStaleDuplicate["frame"]).toBe(beforeDuplicate["frame"]);

    const latestExecution = executionOf(afterStaleDuplicate);
    const freshReplay = await rpc(client, "client.session.submit", {
      sequenceId: submissionId,
      payload: { text: "complete a private DeepInfra request" },
      execution: latestExecution,
    });
    expect(result(freshReplay)).toMatchObject({ status: "admitted" });
    expect(requestCount).toBe(2);
    const afterFreshReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterFreshReplay["frame"]).toBe(afterStaleDuplicate["frame"]);

    const journalAfterReplay = await openJournal(journalPath);
    try {
      const scope = {
        identity: terminalIdentity as unknown as {
          readonly runtimeId: string;
          readonly historyId: string;
          readonly sessionId: string;
        },
        clientId: "private-user",
        submissionId,
      };
      expect(await journalAfterReplay.readSubmission(scope)).toEqual(firstReceipt);
    } finally {
      await journalAfterReplay.close();
    }

    expect(readFileSync(file, "utf8")).toBe("synthetic private workspace\n");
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
    throw new AggregateError(failures, `private DeepInfra cleanup was uncertain at ${temporary}`);
  }
  if (failed) throw testFailure;
}, 15_000);
