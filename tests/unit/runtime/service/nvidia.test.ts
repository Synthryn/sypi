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

const selectedAccount = "nvidia-private-account";
const selectedApiKey = "nvidia-private-key";
const selectedModel = "nvidia-private-model";
const userMessage = "Read the file and try the denied edit.";

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `nvidia-service-${randomUUID()}`, params)),
  );
}

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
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

function stream(chunks: readonly ControlObject[], complete = true): Response {
  return new Response([...chunks.map(event), ...(complete ? ["data: [DONE]\n\n"] : [])].join(""), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function revision(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function captureRequest(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return {
    url,
    method: init.method,
    redirect: init.redirect,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function executionFrom(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted the active execution");
  }
  return object(object(submissions.at(-1))["execution"]);
}

function snapshotFrame(snapshot: ControlObject): ControlValue {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  return parseControlFrame(new TextEncoder().encode(frame)).value;
}

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

function terminalFor(client: PrivateLocalConnection, submissionId: string): Promise<Notification> {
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
      resolve(envelope);
    });
  });
}

function scopeFor(terminal: Notification, submissionId: string): JournalScope {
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
  return {
    identity: { runtimeId, historyId, sessionId },
    clientId: "private-user",
    submissionId,
  };
}

it("private NVIDIA hosted runtime preserves selection streaming receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-nvidia-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const fileDirectory = join(workspaceDirectory, "allowed");
  const file = join(fileDirectory, "notes.txt");
  const initialText = "synthetic private NVIDIA workspace\n";
  const replacementText = "the ungranted edit must not run\n";
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(fileDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(file, initialText);

  const mutableSelection = {
    accountId: selectedAccount,
    apiKey: selectedApiKey,
    model: selectedModel,
  };
  const requests: ReturnType<typeof captureRequest>[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) {
      return stream([
        requestChunk(
          {
            index: 0,
            delta: {
              content: "I will read the file. ",
              tool_calls: [
                {
                  index: 0,
                  id: "nvidia-read-call",
                  type: "function",
                  function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
                },
                {
                  index: 1,
                  id: "nvidia-edit-call",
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
          "nvidia-service-tools",
        ),
      ]);
    }
    if (requests.length === 2) {
      return stream([
        requestChunk(
          {
            index: 0,
            delta: { content: "The note was read; the edit was denied." },
            finish_reason: "stop",
          },
          "nvidia-service-final",
        ),
      ]);
    }
    if (requests.length === 3) {
      return stream(
        [
          requestChunk(
            {
              index: 0,
              delta: { content: "partial output without a terminal marker" },
              finish_reason: null,
            },
            "nvidia-service-unknown",
          ),
        ],
        false,
      );
    }
    throw new Error("private NVIDIA service issued an unexpected provider request");
  };
  const rawProvider = {
    kind: "chat-completions" as const,
    service: "nvidia" as const,
    label: "NVIDIA hosted",
    credentialReference: "nvidia-credential",
    modelReference: "nvidia-model",
    selection: mutableSelection,
    fetcher,
  };
  const provider: PrivateRuntimeProvider = rawProvider;
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let journal: OpenJournal | undefined;
  let testFailure: unknown;
  let failed = false;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "workspace-read", directory: "allowed", operations: ["read"] }],
    });
    mutableSelection.accountId = "mutated-account";
    mutableSelection.apiKey = "mutated-key";
    mutableSelection.model = "mutated-model";
    Reflect.set(rawProvider, "service", "openai");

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
      providerLabel: "NVIDIA hosted",
      nextDestination: { status: "configured", family: "chat-completions", model: selectedModel },
    });
    executionFrom(opened);

    const override = await rpc(client, "client.session.submit", {
      sequenceId: "nvidia-untrusted-override",
      payload: { text: "attempt to replace the private NVIDIA provider" },
      selectionRevision: opened["selectionRevision"],
      provider: "openai",
      accountId: "caller-account",
    });
    expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requests).toHaveLength(0);

    const submissionId = "nvidia-permitted-tool-turn";
    const completedTerminalPromise = terminalFor(client, submissionId);
    const completedSubmit = client.sendFrame(
      encodeRpcRequest("client.session.submit", "nvidia-completed-submit", {
        sequenceId: submissionId,
        payload: { text: userMessage },
        selectionRevision: opened["selectionRevision"],
      }),
    );
    const completedTerminal = await completedTerminalPromise;
    const terminalParams = object(completedTerminal.params);
    expect(terminalParams).toMatchObject({
      submissionId,
      status: "completed",
      text: "The note was read; the edit was denied.",
    });
    expect(JSON.stringify(terminalParams)).not.toContain(selectedApiKey);
    expect(result(parseRpcEnvelope(await completedSubmit))).toMatchObject({ status: "admitted" });
    expect(readFileSync(file, "utf8")).toBe(initialText);

    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://integrate.api.nvidia.com/v1/chat/completions",
      "https://integrate.api.nvidia.com/v1/chat/completions",
    ]);
    expect(requests.map(({ method, redirect }) => ({ method, redirect }))).toEqual([
      { method: "POST", redirect: "manual" },
      { method: "POST", redirect: "manual" },
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${selectedApiKey}`,
      `Bearer ${selectedApiKey}`,
    ]);
    expect(requests.map(({ body }) => body["model"])).toEqual([selectedModel, selectedModel]);
    expect(requests.every(({ body }) => body["stream"] === true)).toBe(true);
    expect(requests.every(({ body }) => !Object.hasOwn(body, "stream_options"))).toBe(true);
    expect(requests.every(({ body }) => !JSON.stringify(body).includes(selectedApiKey))).toBe(true);

    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation)) throw new Error("NVIDIA continuation omitted history");
    expect(object(continuation[2])).toMatchObject({
      role: "assistant",
      tool_calls: [
        { id: "nvidia-read-call", function: { name: "read" } },
        { id: "nvidia-edit-call", function: { name: "edit" } },
      ],
    });
    expect(object(continuation[3])).toMatchObject({
      role: "tool",
      tool_call_id: "nvidia-read-call",
    });
    expect(JSON.parse(object(continuation[3])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: initialText,
    });
    expect(object(continuation[4])).toMatchObject({
      role: "tool",
      tool_call_id: "nvidia-edit-call",
    });
    expect(JSON.parse(object(continuation[4])["content"] as string)).toEqual({
      status: "denied",
      reason: "policy",
    });

    const successScope = scopeFor(completedTerminal, submissionId);
    const completedSnapshot = object(terminalParams["snapshot"]);
    const profileId = object(completedSnapshot["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("terminal omitted its profile id");
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const completedReceipt = await journal.readSubmission(successScope);
    expect(completedReceipt?.recovery).toBe("completed");
    expect(completedReceipt?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effectId: "__sypi_chat_completions_file_loop_round_1__",
          outcome: "completed",
        }),
        expect.objectContaining({ effectId: "nvidia-read-call", outcome: "completed" }),
        expect.objectContaining({
          effectId: "__sypi_chat_completions_file_loop_round_2__",
          outcome: "completed",
        }),
      ]),
    );
    expect(
      await journal.conversation.readRequestCut(
        { ...successScope, profileId },
        "__sypi_chat_completions_file_loop_round_2__",
      ),
    ).toMatchObject({
      providerId: "nvidia-chat-completions",
      accountBindingId: selectedAccount,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "nvidia-chat-completions",
            accountBindingId: selectedAccount,
          },
        },
        { kind: "tool-result", effectId: "nvidia-read-call" },
        { kind: "tool-result", effectId: "nvidia-edit-call" },
      ],
    });

    const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = snapshotFrame(beforeReplay);
    const beforeReplaySequence = await journal.lastSequence();
    const replay = await rpc(client, "client.session.submit", {
      sequenceId: submissionId,
      payload: { text: userMessage },
      selectionRevision: beforeReplay["selectionRevision"],
    });
    expect(result(replay)).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(snapshotFrame(afterReplay)).toEqual(beforeReplayFrame);
    expect(await journal.lastSequence()).toBe(beforeReplaySequence);
    expect(requests).toHaveLength(2);

    const unknownId = "nvidia-unknown-eof";
    const unknownTerminalPromise = terminalFor(client, unknownId);
    const unknownSubmit = client.sendFrame(
      encodeRpcRequest("client.session.submit", "nvidia-unknown-submit", {
        sequenceId: unknownId,
        payload: { text: "Keep this incomplete provider outcome unknown." },
        selectionRevision: afterReplay["selectionRevision"],
      }),
    );
    const unknownTerminal = await unknownTerminalPromise;
    expect(unknownTerminal.params).toMatchObject({ submissionId: unknownId, status: "failed" });
    expect(result(parseRpcEnvelope(await unknownSubmit))).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(3);
    expect(requests[2]?.url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    const unknownReceipt = await journal.readSubmission(scopeFor(unknownTerminal, unknownId));
    expect(unknownReceipt?.recovery).toBe("outcome-unknown");
    expect(unknownReceipt?.effects).toEqual([
      expect.objectContaining({
        effectId: "__sypi_chat_completions_file_loop_round_1__",
        outcome: null,
        recovery: "outcome-unknown",
      }),
    ]);
    expect(requests).toHaveLength(3);
    expect(readFileSync(file, "utf8")).toBe(initialText);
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
  if (journal) {
    try {
      await journal.close();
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
    throw new AggregateError(failures, `private NVIDIA cleanup failed at ${temporary}`);
  }
  if (failed) throw testFailure;
}, 15_000);
