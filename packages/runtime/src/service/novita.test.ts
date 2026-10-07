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

const accountId = "novita-account";
const apiKey = "synthetic-novita-key";
const model = "synthetic-novita-model";
let nextRequestId = 0;

interface CapturedRequest {
  readonly url: string;
  readonly redirect: RequestInit["redirect"];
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
    await client.sendFrame(encodeRpcRequest(method, `novita-${++nextRequestId}`, params)),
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

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("Novita body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    redirect: init.redirect,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function completion(id: string, answer: string): Response {
  return new Response(
    JSON.stringify({
      id,
      object: "chat.completion",
      created: 1_800_000_312,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: answer },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("private Novita profiles preserve history receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-novita-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const requests: CapturedRequest[] = [];
  const selected = { accountId, apiKey, model };
  const novita = { maxOutputTokens: 128 };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "novita",
    novita,
    label: "Synthetic Novita",
    credentialReference: "novita-credential-reference",
    modelReference: "novita-model-reference",
    selection: selected,
    fetcher: async (input, init) => {
      requests.push(captureRequest(input, init));
      return completion(
        `novita-completion-${requests.length}`,
        `Novita answer ${requests.length}.`,
      );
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
    Reflect.set(novita, "maxOutputTokens", 1);
    Reflect.set(selected, "accountId", "mutated-account");
    Reflect.set(selected, "apiKey", "mutated-key");
    Reflect.set(selected, "model", "mutated-model");
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });

    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("private runtime profile id was missing");
    const execution = executionFrom(opened);
    const firstTerminalPromise = notification(client);
    const first = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "novita-first-submit", {
        sequenceId: "novita-first-submission",
        payload: { text: "Remember the first answer." },
        execution,
      }),
    );
    expect(result(parseRpcEnvelope(first))).toMatchObject({ status: "admitted" });
    const firstTerminal = await firstTerminalPromise;
    expect(firstTerminal.params).toMatchObject({ status: "completed", text: "Novita answer 1." });

    const followupOpened = object(result(await rpc(client, "client.runtime.open", {})));
    const followupExecution = executionFrom(followupOpened);
    const secondTerminalPromise = notification(client);
    const second = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "novita-followup-submit", {
        sequenceId: "novita-followup-submission",
        payload: { text: "Use the saved conversation." },
        execution: followupExecution,
      }),
    );
    expect(result(parseRpcEnvelope(second))).toMatchObject({ status: "admitted" });
    const secondTerminal = await secondTerminalPromise;
    expect(secondTerminal.params).toMatchObject({ status: "completed", text: "Novita answer 2." });

    expect(requests).toHaveLength(2);
    expect(
      requests.map(({ url, redirect, headers, body }) => ({
        url,
        redirect,
        authorization: headers.get("authorization"),
        accept: headers.get("accept"),
        contentType: headers.get("content-type"),
        model: body["model"],
        stream: body["stream"],
        maxTokens: body["max_tokens"],
      })),
    ).toEqual(
      [1, 2].map(() => ({
        url: "https://api.novita.ai/openai/v1/chat/completions",
        redirect: "manual",
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
        contentType: "application/json",
        model,
        stream: false,
        maxTokens: 128,
      })),
    );
    for (const { body } of requests) {
      expect(body).not.toHaveProperty("tools");
      expect(body).not.toHaveProperty("tool_choice");
      expect(body).not.toHaveProperty("stream_options");
      expect(JSON.stringify(body)).not.toContain(apiKey);
    }
    expect(requests[1]?.body["messages"]).toEqual([
      { role: "user", content: "Remember the first answer." },
      { role: "assistant", content: "Novita answer 1." },
      { role: "user", content: "Use the saved conversation." },
    ]);

    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const identityValue = object(secondTerminal.params)["identity"];
    const identityFields = object(identityValue);
    if (!identityFields) {
      throw new Error("terminal notification omitted its history identity");
    }
    const runtimeId = identityFields["runtimeId"];
    const historyId = identityFields["historyId"];
    const sessionId = identityFields["sessionId"];
    if (
      typeof runtimeId !== "string" ||
      typeof historyId !== "string" ||
      typeof sessionId !== "string"
    ) {
      throw new Error("terminal notification had an invalid history identity");
    }
    const identity: EventHistoryIdentity = { runtimeId, historyId, sessionId };
    const secondScope = {
      identity,
      clientId: "private-user",
      submissionId: "novita-followup-submission",
    };
    const secondCut = await journal.conversation.readRequestCut(
      { ...secondScope, profileId },
      "__sypi_chat_completions_file_loop_round_1__",
    );
    expect(secondCut).toMatchObject({
      providerId: expect.stringMatching(/^novita-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: accountId,
      records: [
        { kind: "user-message" },
        {
          kind: "assistant-message",
          provider: {
            providerId: expect.stringMatching(/^novita-chat-completions:[a-f0-9]{64}$/u),
            accountBindingId: accountId,
          },
        },
        { kind: "user-message" },
      ],
    });
    const receipt = await journal.readSubmission(secondScope);
    expect(receipt?.recovery).toBe("completed");
    expect(receipt?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effectId: "__sypi_chat_completions_file_loop_round_1__",
          outcome: "completed",
        }),
      ]),
    );
    expect(JSON.stringify(receipt)).not.toContain(apiKey);

    const reopened = object(result(await rpc(client, "client.runtime.open", {})));
    const replayFrame = reopened["frame"];
    if (typeof replayFrame !== "string")
      throw new Error("runtime snapshot omitted its replay frame");
    const beforeReplay = parseControlFrame(new TextEncoder().encode(replayFrame)).value;
    const duplicateExecution = executionFrom(reopened);
    const lastSequence = await journal.lastSequence();
    const duplicate = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "novita-duplicate", {
        sequenceId: "novita-followup-submission",
        payload: { text: "Use the saved conversation." },
        execution: duplicateExecution,
      }),
    );
    expect(result(parseRpcEnvelope(duplicate))).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const afterReplayFrame = afterReplay["frame"];
    if (typeof afterReplayFrame !== "string") throw new Error("runtime snapshot omitted its frame");
    expect(parseControlFrame(new TextEncoder().encode(afterReplayFrame)).value).toEqual(
      beforeReplay,
    );
    expect(await journal.lastSequence()).toBe(lastSequence);
    expect(await journal.readSubmission(secondScope)).toEqual(receipt);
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
