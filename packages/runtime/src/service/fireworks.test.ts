import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { openJournal, type OpenJournal } from "../storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeProvider,
} from "./application.ts";

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
  readonly redirect: string | undefined;
}

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

function result(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return envelope.result;
}

let requestId = 0;

async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<RpcEnvelope> {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `fireworks-private-${++requestId}`, params)),
  );
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const state = object(projection["state"]);
  const submissions = state["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted its active execution");
  }
  const recent = projection["recent"];
  if (!Array.isArray(recent) || recent.length === 0) {
    throw new Error("runtime snapshot omitted its latest event");
  }
  const lastEvent = object(object(recent.at(-1))["event"]);
  if (
    lastEvent["kind"] !== "submission.accepted" ||
    lastEvent["disposition"] !== "started" ||
    lastEvent["execution"] === null
  ) {
    throw new Error("runtime snapshot did not end with a ready execution");
  }
  const submission = submissions
    .map(object)
    .find((item) => item["submissionId"] === lastEvent["submissionId"]);
  if (
    !submission ||
    submission["disposition"] !== "started" ||
    submission["terminal"] !== null ||
    submission["execution"] === null
  ) {
    throw new Error("runtime snapshot omitted its latest ready submission");
  }
  const execution = object(submission["execution"]);
  const offeredExecution = object(lastEvent["execution"]);
  if (
    !["profileId", "runId", "generation", "configRevision"].every(
      (key) => execution[key] === offeredExecution[key],
    )
  ) {
    throw new Error("runtime snapshot ready execution differs from its latest acceptance");
  }
  if (execution["profileId"] !== object(snapshot["profile"])["id"]) {
    throw new Error("runtime execution does not match its selected profile");
  }
  return execution;
}

function identityOf(snapshot: ControlObject): EventHistoryIdentity {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const recent = projection["recent"];
  if (!Array.isArray(recent) || recent.length === 0) {
    throw new Error("runtime snapshot omitted its event identity");
  }
  const identity = object(object(recent.at(-1))["identity"]);
  const { runtimeId, historyId, sessionId } = identity;
  if (
    typeof runtimeId !== "string" ||
    typeof historyId !== "string" ||
    typeof sessionId !== "string"
  ) {
    throw new Error("runtime event omitted its history identity");
  }
  return { runtimeId, historyId, sessionId };
}

function notificationReader(client: PrivateLocalConnection) {
  const queue: Notification[] = [];
  const seen: Notification[] = [];
  const waiting: {
    readonly method: string;
    readonly resolve: (value: Notification) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }[] = [];
  const unsubscribe = client.onFrame((frame) => {
    const parsed = parseRpcEnvelope(frame);
    if (parsed.kind !== "notification") return;
    seen.push(parsed);
    const index = waiting.findIndex((item) => item.method === parsed.method);
    if (index < 0) queue.push(parsed);
    else {
      const [item] = waiting.splice(index, 1);
      if (item) {
        clearTimeout(item.timer);
        item.resolve(parsed);
      }
    }
  });
  return {
    wait(method: string): Promise<Notification> {
      const index = queue.findIndex((item) => item.method === method);
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0] as Notification);
      return new Promise((resolve, reject) => {
        const entry = {
          method,
          resolve,
          timer: setTimeout(() => {
            const waitingIndex = waiting.findIndex((item) => item.resolve === resolve);
            if (waitingIndex >= 0) waiting.splice(waitingIndex, 1);
            reject(new Error(`timed out waiting for ${method}`));
          }, 4_000),
        };
        waiting.push(entry);
      });
    },
    count(method: string): number {
      return seen.filter((item) => item.method === method).length;
    },
    close(): void {
      unsubscribe();
      for (const item of waiting) clearTimeout(item.timer);
      waiting.splice(0);
      queue.splice(0);
    },
  };
}

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function completion(text: string, reasoning: string): Response {
  return new Response(
    [
      event({
        id: "fireworks-private-completion",
        object: "chat.completion.chunk",
        created: 1_800_000_000,
        model: "provider-reported-alias",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", reasoning_content: reasoning, content: text },
            finish_reason: "stop",
          },
        ],
      }),
      event({
        id: "fireworks-private-completion",
        object: "chat.completion.chunk",
        created: 1_800_000_000,
        model: "provider-reported-alias",
        choices: [],
        usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
      }),
      "data: [DONE]\n\n",
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
    redirect: init.redirect,
  };
}

it("private fireworks selection preserves ownership and non-replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-fireworks-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const requests: CapturedRequest[] = [];
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    return completion("Fireworks answer.", "Private reasoning stays out of the display.");
  };
  const provider = {
    label: "Synthetic Fireworks",
    credentialReference: "credential-fireworks",
    modelReference: "model-fireworks",
    selection: {
      accountId: "fireworks-account-17",
      apiKey: "synthetic-fireworks-key-17",
      model: "deployment/private-fireworks-model",
    },
    kind: "chat-completions",
    service: "fireworks",
    fireworks: { reasoningEffort: 4096, reasoningHistory: "preserved" },
    fetcher: selectedFetcher,
  } satisfies PrivateRuntimeProvider;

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
    });
    Reflect.set(provider, "service", "openai");
    Reflect.set(provider, "fireworks", { reasoningEffort: false, reasoningHistory: "disabled" });
    Reflect.set(provider, "fetcher", async () => {
      throw new Error("mutated bootstrap fetcher must not be used");
    });
    Reflect.set(provider.selection, "accountId", "mutated-account");
    Reflect.set(provider.selection, "apiKey", "mutated-key");
    Reflect.set(provider.selection, "model", "mutated-model");

    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    notifications = notificationReader(client);
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const execution = executionOf(opened);
    const identity = identityOf(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was missing");

    const override = await rpc(client, "client.session.submit", {
      sequenceId: "fireworks-untrusted-override",
      payload: { text: "Attempt to replace the trusted provider." },
      execution,
      provider: "deepseek",
      accountId: "untrusted-account",
    } as ControlObject);
    expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requests).toHaveLength(0);

    const terminalPromise = notifications.wait("runtime.session.terminal");
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "fireworks-owned-selection",
          payload: { text: "Use the private configured provider." },
          execution,
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal).toMatchObject({
      method: "runtime.session.terminal",
      params: { status: "completed", text: "Fireworks answer." },
    });
    expect(JSON.stringify(terminal.params)).not.toContain("Private reasoning");
    expect(JSON.stringify(terminal.params)).not.toContain("synthetic-fireworks-key-17");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.fireworks.ai/inference/v1/chat/completions");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer synthetic-fireworks-key-17");
    expect(requests[0]?.redirect).toBe("manual");
    expect(requests[0]?.body).toMatchObject({
      model: "deployment/private-fireworks-model",
      reasoning_effort: 4096,
      reasoning_history: "preserved",
      stream_options: { include_usage: true },
    });
    expect(requests[0]?.body).not.toHaveProperty("accountId");
    expect(JSON.stringify(requests[0]?.body)).not.toContain("synthetic-fireworks-key-17");

    const next = object(result(await rpc(client, "client.runtime.open", {})));
    journalProbe = await openJournal(join(stateDirectory, "journal.sqlite"));
    const scope = {
      identity,
      clientId: "private-user",
      submissionId: "fireworks-owned-selection",
    };
    const beforeDuplicateSequence = await journalProbe.lastSequence();
    const beforeDuplicateEntry = await journalProbe.readSubmission(scope);
    expect(beforeDuplicateEntry?.effects).toHaveLength(1);
    expect(beforeDuplicateEntry?.effects).toMatchObject([
      {
        effectId: "__sypi_chat_completions_file_loop_round_1__",
        outcome: "completed",
      },
    ]);
    const duplicate = result(
      await rpc(client, "client.session.submit", {
        sequenceId: "fireworks-owned-selection",
        payload: { text: "Use the private configured provider." },
        execution: executionOf(next),
      }),
    );
    expect(duplicate).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(1);
    expect(notifications.count("runtime.session.terminal")).toBe(1);
    expect(await journalProbe.lastSequence()).toBe(beforeDuplicateSequence);
    expect(JSON.stringify(await journalProbe.readSubmission(scope))).toBe(
      JSON.stringify(beforeDuplicateEntry),
    );
    await journalProbe.close();
    journalProbe = undefined;

    const laterTerminalPromise = notifications.wait("runtime.session.terminal");
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "fireworks-later-selection",
          payload: { text: "Continue with the same private Fireworks account." },
          execution: executionOf(next),
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    expect(await laterTerminalPromise).toMatchObject({
      params: { status: "completed", text: "Fireworks answer." },
    });
    expect(requests).toHaveLength(2);
    const laterMessages = requests[1]?.body["messages"];
    if (!Array.isArray(laterMessages))
      throw new Error("later Fireworks request omitted its history");
    expect(laterMessages.find((message) => object(message)["role"] === "assistant")).toMatchObject({
      role: "assistant",
      reasoning_content: "Private reasoning stays out of the display.",
    });

    journalProbe = await openJournal(join(stateDirectory, "journal.sqlite"));
    const laterScope = { ...scope, submissionId: "fireworks-later-selection" };
    const requestCut = await journalProbe.conversation.readRequestCut(
      { ...laterScope, profileId },
      "__sypi_chat_completions_file_loop_round_1__",
    );
    const assistant = requestCut?.records.find((record) => record.kind === "assistant-message");
    expect(requestCut).toMatchObject({
      providerId: "fireworks-chat-completions",
      accountBindingId: "fireworks-account-17",
    });
    expect(assistant).toMatchObject({
      provider: {
        providerId: "fireworks-chat-completions",
        accountBindingId: "fireworks-account-17",
        opaque: {
          reasoning_content: "Private reasoning stays out of the display.",
        },
      },
    });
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
      `Fireworks private fixture cleanup is incomplete; reconcile ${temporary}`,
    );
  }
  if (testFailure !== undefined) throw testFailure;
});
