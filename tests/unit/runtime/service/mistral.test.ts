import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";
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
} from "../../../../packages/protocol/src/session-contract.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

interface CapturedRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly redirect: RequestInit["redirect"];
  readonly headers: Headers;
  readonly body: ControlObject;
}

let nextRequestId = 0;

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function chunk(choice: ControlObject, id: string): ControlObject {
  return {
    id,
    object: "chat.completion.chunk",
    created: 1_800_000_293,
    model: "provider-reported-alias",
    choices: [choice],
  };
}

function stream(chunks: readonly ControlObject[]): Response {
  return new Response([...chunks.map(event), "data: [DONE]\n\n"].join(""), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<RpcEnvelope> {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `mistral-service-${++nextRequestId}`, params)),
  );
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime projection omitted its active execution");
  }
  return object(object(submissions.at(-1))["execution"]);
}

function identityOf(snapshot: ControlObject): {
  readonly runtimeId: string;
  readonly historyId: string;
  readonly sessionId: string;
} {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const identity = object(
    object(parseControlFrame(new TextEncoder().encode(frame)).value)["identity"],
  );
  const { runtimeId, historyId, sessionId } = identity;
  if (
    typeof runtimeId !== "string" ||
    typeof historyId !== "string" ||
    typeof sessionId !== "string"
  ) {
    throw new Error("runtime snapshot omitted its event-history identity");
  }
  return { runtimeId, historyId, sessionId };
}

function notificationReader(client: PrivateLocalConnection) {
  const queue: Notification[] = [];
  const waiting: {
    readonly submissionId: string;
    readonly resolve: (value: Notification) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }[] = [];
  const unsubscribe = client.onFrame((frame) => {
    const parsed = parseRpcEnvelope(frame);
    if (parsed.kind !== "notification" || parsed.method !== "runtime.session.terminal") return;
    const params = object(parsed.params);
    const index = waiting.findIndex((entry) => entry.submissionId === params["submissionId"]);
    if (index < 0) queue.push(parsed);
    else {
      const [entry] = waiting.splice(index, 1);
      if (entry) {
        clearTimeout(entry.timer);
        entry.resolve(parsed);
      }
    }
  });
  return {
    wait(submissionId: string): Promise<Notification> {
      const index = queue.findIndex(
        (entry) => object(entry.params)["submissionId"] === submissionId,
      );
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0] as Notification);
      return new Promise((resolve, reject) => {
        const entry = {
          submissionId,
          resolve,
          timer: setTimeout(() => {
            const waitingIndex = waiting.findIndex((item) => item.resolve === resolve);
            if (waitingIndex >= 0) waiting.splice(waitingIndex, 1);
            reject(new Error(`timed out waiting for terminal ${submissionId}`));
          }, 8_000),
        };
        waiting.push(entry);
      });
    },
    close(): void {
      unsubscribe();
      for (const entry of waiting) clearTimeout(entry.timer);
      waiting.splice(0);
      queue.splice(0);
    },
  };
}

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    method: init.method,
    redirect: init.redirect,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function revision(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

it("mistral service preserves selected identity and bounded tool output", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-mistral-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, "allowed", "notes.txt");
  const initialText = "synthetic private Mistral workspace\n";
  const replacementText = "the ungranted Mistral edit must not run\n";
  writeFileSync(file, initialText);

  const apiKey = "synthetic-mistral-key-17";
  const accountId = "mistral-account-17";
  const selectedModel = "synthetic-mistral-model";
  const selection = { accountId, apiKey, model: selectedModel };
  const requests: CapturedRequest[] = [];
  const selectedFetcher: typeof fetch = async (input, init) => {
    const request = captureRequest(input, init);
    requests.push(request);
    if (requests.length === 1) {
      return stream([
        chunk(
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "mistral-read-call",
                  type: "function",
                  function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
                },
                {
                  index: 1,
                  id: "mistral-edit-call",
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
          "mistral-tools",
        ),
      ]);
    }
    if (requests.length === 2) {
      return stream([
        chunk(
          {
            index: 0,
            delta: { content: "The note was read; the ungranted edit was refused." },
            finish_reason: "stop",
          },
          "mistral-final",
        ),
      ]);
    }
    if (requests.length === 3) {
      return new Response(
        event(
          chunk(
            {
              index: 0,
              delta: { content: "partial output without a terminal marker" },
              finish_reason: null,
            },
            "mistral-unknown",
          ),
        ),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    throw new Error("Mistral service issued an unexpected provider request");
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "mistral",
    label: "Synthetic Mistral",
    credentialReference: "credential-mistral",
    modelReference: "model-mistral",
    selection,
    fetcher: selectedFetcher,
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let notifications: ReturnType<typeof notificationReader> | undefined;
  let journalProbe: OpenJournal | undefined;
  let testFailure: unknown;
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
    notifications = notificationReader(client);

    const opened = object(result(await rpc(client, "client.runtime.open", {})));

    // File reads require explicit consent; configured grants alone do not supply it.

    await confirmReadConsent(
      stateDirectory,
      workspaceDirectory,
      object(opened["profile"])["id"] as string,
    );
    executionOf(opened);
    const identity = identityOf(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was missing");
    Reflect.set(provider, "service", "openai");
    Reflect.set(provider, "fetcher", async () => {
      throw new Error("mutated Mistral provider was used");
    });
    Reflect.set(selection, "accountId", "mutated-account");
    Reflect.set(selection, "apiKey", "mutated-key");
    Reflect.set(selection, "model", "mutated-model");

    const override = await rpc(client, "client.session.submit", {
      sequenceId: "mistral-untrusted-override",
      payload: { text: "Attempt to replace the trusted provider." },
      selectionRevision: opened["selectionRevision"],
      provider: "openai",
      accountId: "untrusted-account",
    });
    expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requests).toHaveLength(0);

    const successfulSubmissionId = "mistral-permitted-tool-turn";
    const successfulTerminalPromise = notifications.wait(successfulSubmissionId);
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: successfulSubmissionId,
          payload: { text: "Read the note and try the denied edit." },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    const successfulTerminal = object((await successfulTerminalPromise).params);
    expect(successfulTerminal).toMatchObject({
      submissionId: successfulSubmissionId,
      status: "completed",
      text: "The note was read; the ungranted edit was refused.",
    });
    expect(JSON.stringify(successfulTerminal)).not.toContain(apiKey);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url, method, redirect }) => ({ url, method, redirect }))).toEqual([
      {
        url: "https://api.mistral.ai/v1/chat/completions",
        method: "POST",
        redirect: "manual",
      },
      {
        url: "https://api.mistral.ai/v1/chat/completions",
        method: "POST",
        redirect: "manual",
      },
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${apiKey}`,
      `Bearer ${apiKey}`,
    ]);
    expect(requests.map(({ body }) => body["model"])).toEqual([selectedModel, selectedModel]);
    expect(requests.every(({ body }) => !JSON.stringify(body).includes(apiKey))).toBe(true);
    expect(requests.every(({ body }) => !Object.hasOwn(body, "stream_options"))).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(initialText);

    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation)) throw new Error("Mistral continuation omitted history");
    expect(object(continuation[2])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "mistral-read-call", function: { name: "read" } },
        { id: "mistral-edit-call", function: { name: "edit" } },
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
    const successfulSnapshot = object(successfulTerminal["snapshot"]);
    expect(successfulSnapshot["transcript"]).toContainEqual(
      expect.objectContaining({
        status: "completed",
        content: "The note was read; the ungranted edit was refused.",
      }),
    );

    const journalPath = join(stateDirectory, "journal.sqlite");
    journalProbe = await openJournal(journalPath);
    const successfulScope = {
      identity,
      clientId: "private-user",
      submissionId: successfulSubmissionId,
    };
    const successfulCut = await journalProbe.conversation.readRequestCut(
      { ...successfulScope, profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(successfulCut).toMatchObject({
      providerId: "mistral-chat-completions",
      accountBindingId: "mistral-account-17",
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "mistral-chat-completions",
            accountBindingId: "mistral-account-17",
          },
        },
        { kind: "tool-result", effectId: "mistral-read-call" },
        { kind: "tool-result", effectId: "mistral-edit-call" },
      ],
    });

    const afterSuccess = object(result(await rpc(client, "client.runtime.open", {})));
    executionOf(afterSuccess);

    const unknownSubmissionId = "mistral-unknown-eof";
    const unknownTerminalPromise = notifications.wait(unknownSubmissionId);
    const queue = object(afterSuccess["queue"]);
    await rpc(client, "client.queue.follow", { epoch: queue["epoch"], cursor: queue["cursor"] });
    const queueTerminalPromise = notification(client, "runtime.queue.changed", (notice) => {
      const rows = object(notice.params)["rows"];
      return (
        Array.isArray(rows) &&
        rows.some((row) => {
          const entry = object(row);
          return (
            object(entry["scope"])["submissionId"] === unknownSubmissionId &&
            entry["state"] === "failed"
          );
        })
      );
    });
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: unknownSubmissionId,
          payload: { text: "A request whose terminal response is missing." },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    const unknownTerminal = object((await unknownTerminalPromise).params);
    expect(unknownTerminal).toMatchObject({
      submissionId: unknownSubmissionId,
      status: "failed",
    });
    expect(requests).toHaveLength(3);
    expect(requests[2]?.url).toBe("https://api.mistral.ai/v1/chat/completions");
    expect(requests[2]?.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(requests[2]?.body["model"]).toBe(selectedModel);
    expect(readFileSync(file, "utf8")).toBe(initialText);
    const unknownSnapshot = object(unknownTerminal["snapshot"]);
    expect(unknownSnapshot["transcript"]).toContainEqual(
      expect.objectContaining({
        status: "failed",
        content: "Operation outcome unknown. No automatic replay was attempted.",
      }),
    );
    await queueTerminalPromise;
    const unknownScope = { ...successfulScope, submissionId: unknownSubmissionId };
    const unknownReceipt = await journalProbe.readSubmission(unknownScope);
    expect(unknownReceipt?.recovery).toBe("outcome-unknown");
    expect(unknownReceipt?.effects).toEqual([
      expect.objectContaining({
        effectId: "__sypi_chat_completions_file_loop_round_1__",
        outcome: null,
      }),
    ]);
    expect(
      await journalProbe.conversation.readRequestCut(
        { ...unknownScope, profileId },
        "__sypi_chat_completions_file_loop_round_1__",
      ),
    ).toMatchObject({
      providerId: "mistral-chat-completions",
      accountBindingId: "mistral-account-17",
    });

    const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = beforeReplay["frame"];
    const staleDuplicate = await rpc(client, "client.session.submit", {
      sequenceId: unknownSubmissionId,
      payload: { text: "A request whose terminal response is missing." },
      selectionRevision: opened["selectionRevision"],
    });
    expect(staleDuplicate).toMatchObject({ kind: "response", result: { status: "admitted" } });
    expect(requests).toHaveLength(3);
    expect(readFileSync(file, "utf8")).toBe(initialText);
    const afterStaleReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterStaleReplay["frame"]).toBe(beforeReplayFrame);
    expect(await journalProbe.readSubmission(unknownScope)).toEqual(unknownReceipt);

    const freshDuplicate = await rpc(client, "client.session.submit", {
      sequenceId: unknownSubmissionId,
      payload: { text: "A request whose terminal response is missing." },
      selectionRevision: afterStaleReplay["selectionRevision"],
    });
    expect(result(freshDuplicate)).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(3);
    const afterFreshReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterFreshReplay["frame"]).toBe(beforeReplayFrame);
    expect(await journalProbe.readSubmission(unknownScope)).toEqual(unknownReceipt);
    expect(readFileSync(file, "utf8")).toBe(initialText);
  } catch (error) {
    testFailure = error;
  }

  const cleanupErrors: unknown[] = [];
  try {
    notifications?.close();
  } catch (error) {
    cleanupErrors.push(error);
  }
  if (client) {
    try {
      await client.close();
      client = undefined;
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (journalProbe) {
    try {
      await journalProbe.close();
      journalProbe = undefined;
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (application) {
    try {
      await application.waitForActiveDispatches();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await application.close();
      application = undefined;
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (cleanupErrors.length === 0) {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      testFailure === undefined ? cleanupErrors : [testFailure, ...cleanupErrors],
      `private Mistral fixture cleanup is incomplete; reconcile ${temporary}`,
    );
  }
  if (testFailure !== undefined) throw testFailure;
}, 15_000);
