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

const selectedAccount = "deepseek-service-account";
const selectedApiKey = "deepseek-service-key";
const selectedModel = "deepseek-selected-model";
const message = "Use the explicitly selected private service.";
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
    await client.sendFrame(encodeRpcRequest(method, `deepseek-service-${++nextRequestId}`, params)),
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

type Notification = Extract<RpcEnvelope, { readonly kind: "notification" }>;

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

function chatStream(delta: ControlObject, finishReason: string): Response {
  const chunk = {
    id: "deepseek-service-completion",
    object: "chat.completion.chunk",
    created: 1_800_000_282,
    model: "service-reported-alias",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  } satisfies ControlObject;
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function captureRequest(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) {
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

it("private deepseek selection preserves ownership and non-replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-deepseek-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const mutableSelection = {
    accountId: selectedAccount,
    apiKey: selectedApiKey,
    model: selectedModel,
  };
  const mutableThinking = { enabled: false, effort: "max" as const };
  const requests: ReturnType<typeof captureRequest>[] = [];
  const rawProvider = {
    kind: "chat-completions" as const,
    service: "deepseek" as "deepseek" | "openai",
    thinking: mutableThinking,
    label: "DeepSeek personal",
    credentialReference: "deepseek-private-credential",
    modelReference: "deepseek-private-model",
    selection: mutableSelection,
    fetcher: (async (input, init) => {
      requests.push(captureRequest(input, init));
      return chatStream({ role: "assistant", content: "Owned DeepSeek answer." }, "stop");
    }) satisfies typeof fetch,
  };
  const provider: PrivateRuntimeProvider = rawProvider;
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let journal: OpenJournal | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });

    mutableSelection.accountId = "later-account";
    mutableSelection.apiKey = "later-key";
    mutableSelection.model = "later-model";
    mutableThinking.enabled = true;
    Reflect.set(rawProvider, "service", "openai");

    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    expect(opened).toMatchObject({
      providerLabel: "DeepSeek personal",
      nextDestination: { status: "configured", family: "chat-completions", model: selectedModel },
    });
    const execution = executionFrom(opened);

    const attemptedOverride = await rpc(client, "client.session.submit", {
      sequenceId: "deepseek-client-override",
      payload: { text: message },
      execution,
      provider: "responses",
      service: "openai",
      accountId: "untrusted-account",
    });
    expect(attemptedOverride).toMatchObject({
      kind: "response",
      error: { code: -32602 },
    });
    expect(requests).toHaveLength(0);

    const terminalPromise = notification(client);
    const submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", "deepseek-private-submit", {
        sequenceId: "deepseek-private-sequence",
        payload: { text: message },
        execution,
      }),
    );
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: "deepseek-private-sequence",
      status: "completed",
      text: "Owned DeepSeek answer.",
    });
    expect(JSON.stringify(terminal.params)).not.toContain(selectedApiKey);
    expect(result(parseRpcEnvelope(await submissionPromise))).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.deepseek.com/chat/completions");
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selectedApiKey}`);
    expect(JSON.stringify(requests[0]?.body)).not.toContain(selectedApiKey);
    expect(requests[0]?.body).toMatchObject({
      model: selectedModel,
      thinking: { type: "disabled" },
      reasoning_effort: "none",
    });

    const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = beforeReplay["frame"];
    if (typeof beforeReplayFrame !== "string") throw new Error("snapshot omitted its frame");
    const beforeProjection = object(
      parseControlFrame(new TextEncoder().encode(beforeReplayFrame)).value,
    );
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const beforeSequence = await journal.lastSequence();
    const duplicate = await rpc(client, "client.session.submit", {
      sequenceId: "deepseek-private-sequence",
      payload: { text: message },
      execution: executionFrom(beforeReplay),
    });
    expect(result(duplicate)).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const afterReplayFrame = afterReplay["frame"];
    if (typeof afterReplayFrame !== "string") throw new Error("snapshot omitted its frame");
    expect(parseControlFrame(new TextEncoder().encode(afterReplayFrame)).value).toEqual(
      beforeProjection,
    );
    expect(await journal.lastSequence()).toBe(beforeSequence);
    expect(requests).toHaveLength(1);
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
