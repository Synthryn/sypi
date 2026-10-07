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

const accountId = "anonymous-local-account";
const model = "synthetic-loopback-model";
const endpoint = "http://127.0.0.19:80/v1/chat/completions";
const sequenceId = "anonymous-local-submission";
const prompt = "Answer from the selected anonymous local model.";
const answer = "The local fixture response.";
let nextRequestId = 0;

interface CapturedRequest {
  readonly url: string;
  readonly redirect: RequestInit["redirect"];
  readonly credentials: RequestInit["credentials"];
  readonly headers: Headers;
  readonly body: ControlObject;
}

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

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
    await client.sendFrame(encodeRpcRequest(method, `anonymous-local-${++nextRequestId}`, params)),
  );
}

function executionFrom(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted a ready execution");
  }
  return object(object(submissions.at(-1))["execution"]);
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

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("local provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    redirect: init.redirect,
    credentials: init.credentials,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function completion(): Response {
  return new Response(
    JSON.stringify({
      id: "anonymous-local-completion",
      object: "chat.completion",
      created: 1_800_000_311,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: answer },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("private anonymous local profiles preserve receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-anonymous-local-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const local = { endpoint, capabilities: "none" as "none" | "functions" };
  const selection = { accountId, apiKey: "", model };
  const requests: CapturedRequest[] = [];
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "local",
    local,
    label: "Synthetic anonymous local model",
    credentialReference: "anonymous-local-binding",
    modelReference: "anonymous-local-model",
    selection,
    fetcher: async (input, init) => {
      requests.push(captureRequest(input, init));
      return completion();
    },
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let journal: OpenJournal | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    local.endpoint = "http://192.168.1.20:4317/v1/chat/completions";
    local.capabilities = "functions";
    selection.accountId = "mutated-account";
    selection.apiKey = "mutated-key";
    selection.model = "mutated-model";

    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const execution = executionFrom(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("private runtime profile id was missing");

    const terminalPromise = notification(client, "runtime.session.terminal");
    const submitted = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "anonymous-local-submit", {
        sequenceId,
        payload: { text: prompt },
        execution,
      }),
    );
    expect(result(parseRpcEnvelope(submitted))).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: sequenceId,
      status: "completed",
      text: answer,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: endpoint,
      redirect: "manual",
      credentials: "omit",
      body: { model, stream: false, messages: [{ role: "user", content: prompt }] },
    });
    expect(requests[0]?.body).not.toHaveProperty("tools");
    expect(requests[0]?.body).not.toHaveProperty("tool_choice");
    expect(requests[0]?.body).not.toHaveProperty("stream_options");
    expect(requests[0]?.headers.get("authorization")).toBeNull();
    expect(requests[0]?.headers.get("cookie")).toBeNull();

    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const terminalParams = object(terminal.params);
    const identityFields = object(terminalParams["identity"]);
    const runtimeId = identityFields["runtimeId"];
    const historyId = identityFields["historyId"];
    const sessionId = identityFields["sessionId"];
    if (
      typeof runtimeId !== "string" ||
      typeof historyId !== "string" ||
      typeof sessionId !== "string"
    ) {
      throw new Error("terminal notification omitted its history identity");
    }
    const scope = {
      identity: { runtimeId, historyId, sessionId } satisfies EventHistoryIdentity,
      clientId: "private-user",
      submissionId: sequenceId,
    };
    const requestId = "__sypi_chat_completions_file_loop_round_1__";
    const history = await journal.conversation.readRequestCut({ ...scope, profileId }, requestId);
    expect(history).toMatchObject({
      providerId: expect.stringMatching(/^local-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: accountId,
      records: [{ kind: "user-message", content: { text: prompt } }],
    });
    const receipt = await journal.readSubmission(scope);
    expect(receipt?.recovery).toBe("completed");
    expect(receipt?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ effectId: requestId, outcome: "completed" }),
      ]),
    );

    const beforeFollowup = object(result(await rpc(client, "client.runtime.open", {})));
    const followupSequenceId = `${sequenceId}-follow-up`;
    const followupPrompt = "Continue using the same selected local profile.";
    const followupTerminalPromise = notification(client, "runtime.session.terminal");
    const followupSubmitted = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "anonymous-local-follow-up", {
        sequenceId: followupSequenceId,
        payload: { text: followupPrompt },
        execution: executionFrom(beforeFollowup),
      }),
    );
    expect(result(parseRpcEnvelope(followupSubmitted))).toMatchObject({ status: "admitted" });
    const followupTerminal = await followupTerminalPromise;
    expect(followupTerminal.params).toMatchObject({
      submissionId: followupSequenceId,
      status: "completed",
      text: answer,
    });
    expect(requests).toHaveLength(2);
    const followupMessages = requests[1]?.body["messages"];
    if (!Array.isArray(followupMessages)) {
      throw new Error("subsequent local request omitted saved conversation messages");
    }
    expect(followupMessages).toContainEqual({ role: "assistant", content: answer });

    const followupScope = { ...scope, submissionId: followupSequenceId };
    const subsequentCut = await journal.conversation.readRequestCut(
      { ...followupScope, profileId },
      requestId,
    );
    expect(subsequentCut).toMatchObject({
      providerId: expect.stringMatching(/^local-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: accountId,
      records: [
        { kind: "user-message", content: { text: prompt } },
        {
          kind: "assistant-message",
          content: { text: answer },
          provider: {
            providerId: expect.stringMatching(/^local-chat-completions:[a-f0-9]{64}$/u),
            accountBindingId: accountId,
          },
        },
        { kind: "user-message", content: { text: followupPrompt } },
      ],
    });

    const reopened = object(result(await rpc(client, "client.runtime.open", {})));
    const frame = reopened["frame"];
    if (typeof frame !== "string") throw new Error("runtime snapshot omitted its replay frame");
    const beforeReplay = parseControlFrame(new TextEncoder().encode(frame)).value;
    const nextExecution = executionFrom(reopened);
    const lastSequence = await journal.lastSequence();
    const duplicate = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "anonymous-local-duplicate", {
        sequenceId,
        payload: { text: prompt },
        execution: nextExecution,
      }),
    );
    expect(result(parseRpcEnvelope(duplicate))).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const afterReplayFrame = afterReplay["frame"];
    if (typeof afterReplayFrame !== "string") throw new Error("replay snapshot omitted its frame");
    expect(parseControlFrame(new TextEncoder().encode(afterReplayFrame)).value).toEqual(
      beforeReplay,
    );
    expect(await journal.lastSequence()).toBe(lastSequence);
    expect(await journal.readSubmission(scope)).toEqual(receipt);
    expect(requests).toHaveLength(2);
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
