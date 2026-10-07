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
import { openJournal, type OpenJournal } from "../storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeProvider,
} from "./application.ts";

const filePath = "allowed/notes.txt";
const initialText = "synthetic Venice workspace note\n";
const accountId = "venice-account";
const apiKey = "synthetic-venice-api-key";
const model = "synthetic-venice-model";
const sequenceId = "venice-submission";
const callId = "venice-read-call";

interface CapturedRequest {
  readonly url: string;
  readonly redirect: RequestInit["redirect"];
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
    await client.sendFrame(encodeRpcRequest(method, `venice-${++nextRequestId}`, params)),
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
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    redirect: init.redirect,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function completion(id: string, message: ControlObject, finishReason: string): Response {
  return new Response(
    JSON.stringify({
      id,
      object: "chat.completion",
      created: 1_800_000_308,
      model: "provider-reported-alias",
      choices: [{ index: 0, message, finish_reason: finishReason, stop_reason: null }],
      usage: {
        prompt_tokens: 13,
        completion_tokens: 5,
        total_tokens: 18,
        prompt_tokens_details: null,
        completion_tokens_details: null,
      },
      cost: { diem: 0, usd: 0 },
      prompt_logprobs: null,
      venice_parameters: { include_venice_system_prompt: false },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("private Venice choices preserve receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-venice-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, filePath);
  writeFileSync(file, initialText);

  const call = {
    id: callId,
    type: "function",
    function: { name: "read", arguments: JSON.stringify({ path: filePath }) },
  };
  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const request = captureRequest(input, init);
    requests.push(request);
    if (requests.length === 1) {
      return completion(
        "venice-service-tool",
        { role: "assistant", content: null, reasoning_content: null, tool_calls: [call] },
        "tool_calls",
      );
    }
    if (requests.length === 2) {
      return completion(
        "venice-service-final",
        { role: "assistant", content: "The selected note was read." },
        "stop",
      );
    }
    throw new Error("private Venice provider request was unexpectedly replayed");
  };
  const venice = { includeSystemPrompt: false };
  const selected = { accountId, apiKey, model };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "venice",
    venice,
    label: "Synthetic Venice",
    credentialReference: "venice-credential-reference",
    modelReference: "venice-model-reference",
    selection: selected,
    fetcher,
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let journal: OpenJournal | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "read-note", directory: "allowed", operations: ["read"] }],
    });
    Reflect.set(provider, "service", "openai");
    Reflect.set(venice, "includeSystemPrompt", true);
    Reflect.set(selected, "accountId", "mutated-account");
    Reflect.set(selected, "apiKey", "mutated-key");
    Reflect.set(selected, "model", "mutated-model");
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
      encodeRpcRequest("client.session.submit", "venice-submit", {
        sequenceId,
        payload: { text: "Read the selected note." },
        execution,
      }),
    );
    expect(result(parseRpcEnvelope(submitted))).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: sequenceId,
      status: "completed",
      text: "The selected note was read.",
    });
    expect(readFileSync(file, "utf8")).toBe(initialText);
    expect(requests).toHaveLength(2);
    expect(
      requests.map(({ url, redirect, headers, body }) => ({
        url,
        redirect,
        authorization: headers.get("authorization"),
        accept: headers.get("accept"),
        model: body["model"],
        stream: body["stream"],
        systemPrompt: object(body["venice_parameters"])["include_venice_system_prompt"],
      })),
    ).toEqual(
      [1, 2].map(() => ({
        url: "https://api.venice.ai/api/v1/chat/completions",
        redirect: "manual",
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
        model,
        stream: false,
        systemPrompt: false,
      })),
    );
    const continuation = requests[1]?.body["messages"];
    if (!Array.isArray(continuation)) throw new Error("Venice continuation omitted native history");
    expect(continuation[1]).toMatchObject({
      role: "assistant",
      content: null,
      tool_calls: [call],
    });
    expect(continuation[2]).toMatchObject({ role: "tool", tool_call_id: callId });
    expect(JSON.parse(object(continuation[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: initialText,
    });

    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const identity = object(terminal.params)["identity"];
    if (identity === null || typeof identity !== "object" || Array.isArray(identity)) {
      throw new Error("terminal notification omitted its history identity");
    }
    const scope = {
      identity: identity as {
        readonly runtimeId: string;
        readonly historyId: string;
        readonly sessionId: string;
      },
      clientId: "private-user",
      submissionId: sequenceId,
    };
    const history = await journal.conversation.readRequestCut(
      { ...scope, profileId },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: expect.stringMatching(/^venice-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: accountId,
    });
    const receipt = await journal.readSubmission(scope);
    expect(receipt?.recovery).toBe("completed");
    expect(receipt?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effectId: "__sypi_chat_completions_file_loop_round_1__",
          outcome: "completed",
        }),
        expect.objectContaining({ effectId: callId, outcome: "completed" }),
        expect.objectContaining({
          effectId: "__sypi_chat_completions_file_loop_round_2__",
          outcome: "completed",
        }),
      ]),
    );

    const reopened = object(result(await rpc(client, "client.runtime.open", {})));
    const frame = reopened["frame"];
    if (typeof frame !== "string") throw new Error("runtime snapshot omitted its replay frame");
    const beforeReplay = parseControlFrame(new TextEncoder().encode(frame)).value;
    const nextExecution = executionFrom(reopened);
    const lastSequence = await journal.lastSequence();
    const duplicate = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "venice-duplicate", {
        sequenceId,
        payload: { text: "Read the selected note." },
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
    expect(readFileSync(file, "utf8")).toBe(initialText);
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
