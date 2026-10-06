import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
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

const filePath = "allowed/notes.txt";
const initialText = "private service note\n";
const selectedAccount = "chat-service-account-52";
const selectedApiKey = "chat-service-key-52";
const selectedModel = "chat-service-model-52";
const sequenceId = "chat-service-submission";
const replacementText = "edited by the selected private model\n";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
}

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;
let nextRequestId = 0;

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

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `chat-service-${++nextRequestId}`, params)),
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
  const execution = object(object(submissions.at(-1))["execution"]);
  return execution;
}

function notification(client: PrivateLocalConnection, method: string): Promise<Notification> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error(`timed out waiting for ${method}`));
    }, 4_000);
    unsubscribe = client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind !== "notification" || parsed.method !== method) return;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(parsed);
    });
  });
}

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function chatStream(chunks: readonly ControlObject[]): Response {
  return new Response([...chunks.map(event), "data: [DONE]\n\n"].join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function completion(id: string, choice: ControlObject): ControlObject {
  return {
    id,
    object: "chat.completion.chunk",
    created: 1_800_000_052,
    model: "provider-reported-alias",
    choices: [choice],
  };
}

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function revision(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

it("private chat completions uses the selected account without replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chat-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, filePath);
  writeFileSync(file, initialText);

  const mutableSelection = {
    accountId: selectedAccount,
    apiKey: selectedApiKey,
    model: selectedModel,
  };
  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) {
      return chatStream([
        completion("chatcmpl-service-edit", {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "service-edit-call",
                type: "function",
                function: {
                  name: "edit",
                  arguments: JSON.stringify({
                    path: filePath,
                    expectedRevision: revision(initialText),
                    replacement: replacementText,
                  }),
                },
              },
            ],
          },
          finish_reason: "tool_calls",
        }),
      ]);
    }
    if (requests.length === 2) {
      return chatStream([
        completion("chatcmpl-service-final", {
          index: 0,
          delta: { role: "assistant", content: "The selected note was edited." },
          finish_reason: "stop",
        }),
      ]);
    }
    throw new Error("private provider request was unexpectedly replayed");
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    label: "Private Chat Completions",
    credentialReference: "chat-service-credential-reference",
    modelReference: "chat-service-model-reference",
    selection: mutableSelection,
    fetcher,
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let approvalClient: PrivateLocalConnection | undefined;
  let journal: OpenJournal | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "edit-note", directory: "allowed", operations: ["read", "edit"] }],
    });
    mutableSelection.accountId = "later-account";
    mutableSelection.apiKey = "later-key";
    mutableSelection.model = "later-model";
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    approvalClient = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const execution = executionFrom(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("private runtime profile id was missing");
    const terminalPromise = notification(client, "runtime.session.terminal");
    const approvalPending = notification(client, "runtime.approval.pending");
    const submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", "chat-service-submit-1", {
        sequenceId,
        payload: { text: "Edit the selected note." },
        execution,
      }),
    );
    await approvalPending;
    const approvalPeer = createRemoteProfilePeer(approvalClient);
    const approvalWorkspace = await approvalPeer.openWorkspace();
    expect(approvalWorkspace.nextDestination).toMatchObject({
      profileId,
      status: "configured",
      family: "chat-completions",
      model: selectedModel,
    });
    const approval = approvalWorkspace.pendingApproval;
    if (!approval) throw new Error("remote client did not decode the pending edit approval");
    expect(approval).toMatchObject({
      operation: "edit",
      principal: { kind: "model", provider: "chat-completions", model: selectedModel },
      path: filePath,
      expectedRevision: revision(initialText),
      replacement: replacementText,
    });
    await approvalPeer.decideApproval(approval, "approve");
    const submission = parseRpcEnvelope(await submissionPromise);
    expect(result(submission)).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: sequenceId,
      status: "completed",
      text: "The selected note was edited.",
    });
    expect(readFileSync(file, "utf8")).toBe(replacementText);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.openai.com/v1/chat/completions",
      "https://api.openai.com/v1/chat/completions",
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${selectedApiKey}`,
      `Bearer ${selectedApiKey}`,
    ]);
    expect(requests.map(({ body }) => body["model"])).toEqual([selectedModel, selectedModel]);
    expect(requests[0]?.body["stream_options"]).toEqual({ include_usage: true });

    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const terminalParams = object(terminal.params);
    const rawIdentity = object(terminalParams["identity"]);
    const runtimeId = rawIdentity["runtimeId"];
    const historyId = rawIdentity["historyId"];
    const sessionId = rawIdentity["sessionId"];
    if (
      typeof runtimeId !== "string" ||
      typeof historyId !== "string" ||
      typeof sessionId !== "string"
    ) {
      throw new Error("private runtime notification omitted its history identity");
    }
    const identity: EventHistoryIdentity = { runtimeId, historyId, sessionId };
    const history = await journal.conversation.readRequestCut(
      {
        identity,
        clientId: "private-user",
        profileId,
        submissionId: sequenceId,
      },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "openai-chat-completions",
      accountBindingId: selectedAccount,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "openai-chat-completions",
            accountBindingId: selectedAccount,
          },
        },
        { kind: "tool-result", effectId: "service-edit-call" },
      ],
    });

    const reopened = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = reopened["frame"];
    if (typeof beforeReplayFrame !== "string") {
      throw new Error("runtime snapshot omitted its frame before duplicate replay");
    }
    const beforeReplayProjection = object(
      parseControlFrame(new TextEncoder().encode(beforeReplayFrame)).value,
    );
    const beforeReplayState = object(beforeReplayProjection["state"]);
    const beforeReplaySubmissions = beforeReplayState["submissions"];
    if (!Array.isArray(beforeReplaySubmissions)) {
      throw new Error("runtime snapshot omitted its submissions before duplicate replay");
    }
    const terminalProjection = beforeReplaySubmissions
      .map(object)
      .find((candidate) => candidate["submissionId"] === sequenceId);
    expect(terminalProjection).toMatchObject({
      submissionId: sequenceId,
      disposition: "started",
      terminal: "completed",
      execution: object(terminalParams["execution"]),
    });
    const nextReadyBefore = executionFrom(reopened);
    const journalSequenceBefore = await journal.lastSequence();
    const duplicate = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "chat-service-submit-2", {
          sequenceId,
          payload: { text: "Edit the selected note." },
          execution: nextReadyBefore,
        }),
      ),
    );
    expect(result(duplicate)).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(replacementText);

    const changedPayload = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "chat-service-submit-conflict", {
          sequenceId,
          payload: { text: "Change the original submission." },
          execution: nextReadyBefore,
        }),
      ),
    );
    expect(result(changedPayload)).toMatchObject({ status: "conflict" });
    const staleExecution = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "chat-service-submit-stale", {
          sequenceId: "chat-service-stale-execution",
          payload: { text: "Do not submit from a stale run." },
          execution,
        }),
      ),
    );
    expect(staleExecution).toMatchObject({
      kind: "response",
      error: { code: -32008, message: "stale runtime execution" },
    });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const afterReplayFrame = afterReplay["frame"];
    if (typeof afterReplayFrame !== "string") {
      throw new Error("runtime snapshot omitted its frame after duplicate replay");
    }
    const afterReplayProjection = object(
      parseControlFrame(new TextEncoder().encode(afterReplayFrame)).value,
    );
    expect(afterReplayProjection).toEqual(beforeReplayProjection);
    expect(executionFrom(afterReplay)).toEqual(nextReadyBefore);
    expect(await journal.lastSequence()).toBe(journalSequenceBefore);
    expect(requests).toHaveLength(2);
    expect(readFileSync(file, "utf8")).toBe(replacementText);
  } finally {
    await client?.close().catch(() => undefined);
    await approvalClient?.close().catch(() => undefined);
    await journal?.close();
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});
