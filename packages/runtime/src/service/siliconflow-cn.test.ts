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
const initialText = "private CN service note\n";
const accountId = "siliconflow-cn-account";
const apiKey = "siliconflow-cn-private-key";
const model = "siliconflow-cn-model";
const sequenceId = "siliconflow-cn-submission";
const callId = "siliconflow-cn-read-call";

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
    await client.sendFrame(encodeRpcRequest(method, `siliconflow-cn-${++nextRequestId}`, params)),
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
      created: 1_800_000_052,
      model: "provider-reported-alias",
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("private SiliconFlow CN completion preserves receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-siliconflow-cn-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, filePath);
  writeFileSync(file, initialText);

  const requests: CapturedRequest[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) {
      return completion(
        "cn-service-tool",
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: callId,
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: filePath }) },
            },
          ],
        },
        "tool_calls",
      );
    }
    if (requests.length === 2) {
      return completion(
        "cn-service-final",
        { role: "assistant", content: "The note was read." },
        "stop",
      );
    }
    throw new Error("private CN provider request was unexpectedly replayed");
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "siliconflow-cn",
    label: "Private SiliconFlow CN",
    credentialReference: "siliconflow-cn-credential-reference",
    modelReference: "siliconflow-cn-model-reference",
    selection: { accountId, apiKey, model },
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
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const execution = executionFrom(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("private runtime profile id was missing");
    const terminalPromise = notification(client, "runtime.session.terminal");
    const submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", "siliconflow-cn-submit", {
        sequenceId,
        payload: { text: "Read the selected note." },
        execution,
      }),
    );
    expect(result(parseRpcEnvelope(await submissionPromise))).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: sequenceId,
      status: "completed",
      text: "The note was read.",
    });
    expect(readFileSync(file, "utf8")).toBe(initialText);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.siliconflow.cn/v1/chat/completions",
      "https://api.siliconflow.cn/v1/chat/completions",
    ]);
    expect(requests.map(({ redirect }) => redirect)).toEqual(["manual", "manual"]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      `Bearer ${apiKey}`,
      `Bearer ${apiKey}`,
    ]);
    expect(requests.map(({ headers }) => headers.get("accept"))).toEqual([
      "application/json",
      "application/json",
    ]);
    expect(requests[0]?.body).toMatchObject({ model, stream: false });
    expect(requests[0]?.body).not.toHaveProperty("stream_options");
    const messages = requests[1]?.body["messages"];
    if (!Array.isArray(messages)) throw new Error("CN continuation omitted native tool history");
    expect(messages[1]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: callId,
          type: "function",
          function: { name: "read", arguments: JSON.stringify({ path: filePath }) },
        },
      ],
    });
    expect(messages[2]).toMatchObject({ role: "tool", tool_call_id: callId });
    expect(JSON.parse(object(messages[2])["content"] as string)).toMatchObject({
      status: "completed",
      operation: "read",
      text: initialText,
    });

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
      throw new Error("terminal notification omitted its history identity");
    }
    const identity: EventHistoryIdentity = { runtimeId, historyId, sessionId };
    const scope = { identity, clientId: "private-user", submissionId: sequenceId };
    const history = await journal.conversation.readRequestCut(
      {
        ...scope,
        profileId,
      },
      "__sypi_chat_completions_file_loop_round_2__",
    );
    expect(history).toMatchObject({
      providerId: "siliconflow-cn-chat-completions",
      accountBindingId: accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: "siliconflow-cn-chat-completions",
            accountBindingId: accountId,
          },
        },
        { kind: "tool-result", effectId: callId },
      ],
    });
    const completedReceipt = await journal.readSubmission(scope);
    expect(completedReceipt?.recovery).toBe("completed");
    expect(completedReceipt?.effects).toEqual(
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
    const beforeReplayFrame = reopened["frame"];
    if (typeof beforeReplayFrame !== "string")
      throw new Error("runtime snapshot omitted its replay frame");
    const beforeReplay = parseControlFrame(new TextEncoder().encode(beforeReplayFrame)).value;
    const nextExecution = executionFrom(reopened);
    const journalSequence = await journal.lastSequence();
    const duplicate = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "siliconflow-cn-duplicate", {
          sequenceId,
          payload: { text: "Read the selected note." },
          execution: nextExecution,
        }),
      ),
    );
    expect(result(duplicate)).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const afterReplayFrame = afterReplay["frame"];
    if (typeof afterReplayFrame !== "string") {
      throw new Error("runtime snapshot omitted its replay frame after duplicate submission");
    }
    expect(parseControlFrame(new TextEncoder().encode(afterReplayFrame)).value).toEqual(
      beforeReplay,
    );
    expect(await journal.lastSequence()).toBe(journalSequence);
    expect(await journal.readSubmission(scope)).toEqual(completedReceipt);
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
