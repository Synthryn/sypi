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

const selectedAccount = "moonshot-private-account";
const selectedApiKey = "moonshot-private-key";
const selectedModel = "kimi-k2.6";
const firstMessage = "Use the explicitly selected Kimi API model.";
const followupMessage = "Continue with the same configured history.";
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
    await client.sendFrame(encodeRpcRequest(method, `moonshot-private-${++nextRequestId}`, params)),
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

function captureRequest(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) {
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

function completion(
  id: string,
  model: string,
  content: string,
  reasoningContent: string,
): Response {
  return new Response(
    JSON.stringify({
      id,
      object: "chat.completion",
      created: 1_800_000_314,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content, reasoning_content: reasoningContent },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 18,
        completion_tokens: 12,
        total_tokens: 30,
        cached_tokens: 3,
        prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 5 },
      },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("private Moonshot profile preserves configured history and does not replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-moonshot-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const mutableSelection = {
    accountId: selectedAccount,
    apiKey: selectedApiKey,
    model: selectedModel,
  };
  const mutableSettings: {
    thinking: { type: "enabled" | "disabled"; keep: null | "all" };
    maxCompletionTokens: number;
    responseMode: "json" | "sse";
    cacheWriteTtl: "5m" | "1h";
  } = {
    thinking: { type: "enabled", keep: "all" },
    maxCompletionTokens: 16_384,
    responseMode: "json",
    cacheWriteTtl: "1h",
  };
  const requests: ReturnType<typeof captureRequest>[] = [];
  const rawProvider = {
    kind: "chat-completions" as const,
    service: "moonshot" as "moonshot" | "openai",
    moonshot: mutableSettings,
    label: "Moonshot personal",
    credentialReference: "moonshot-private-credential",
    modelReference: "moonshot-private-model",
    selection: mutableSelection,
    fetcher: (async (input, init) => {
      requests.push(captureRequest(input, init));
      if (requests.length === 1) {
        return completion(
          "moonshot-private-first",
          selectedModel,
          "First answer.",
          "First reasoning.",
        );
      }
      if (requests.length === 2) {
        return completion(
          "moonshot-private-second",
          selectedModel,
          "Second answer.",
          "Second reasoning.",
        );
      }
      throw new Error("private Moonshot request was unexpectedly repeated");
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
    mutableSelection.model = "kimi-k3";
    mutableSettings.thinking = { type: "disabled", keep: null };
    mutableSettings.maxCompletionTokens = 4_096;
    mutableSettings.responseMode = "sse";
    mutableSettings.cacheWriteTtl = "5m";
    Reflect.set(rawProvider, "service", "openai");

    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    expect(opened).toMatchObject({
      providerLabel: "Moonshot personal",
      nextDestination: { status: "configured", family: "chat-completions", model: selectedModel },
    });
    const execution = executionFrom(opened);

    const attemptedOverride = await rpc(client, "client.session.submit", {
      sequenceId: "moonshot-client-override",
      payload: { text: firstMessage },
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

    let terminalPromise = notification(client);
    let submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", "moonshot-private-submit-one", {
        sequenceId: "moonshot-private-sequence-one",
        payload: { text: firstMessage },
        execution,
      }),
    );
    const firstTerminal = await terminalPromise;
    expect(firstTerminal.params).toMatchObject({
      submissionId: "moonshot-private-sequence-one",
      status: "completed",
      text: "First answer.",
    });
    expect(result(parseRpcEnvelope(await submissionPromise))).toMatchObject({ status: "admitted" });

    const afterFirst = object(result(await rpc(client, "client.runtime.open", {})));
    terminalPromise = notification(client);
    submissionPromise = client.sendFrame(
      encodeRpcRequest("client.session.submit", "moonshot-private-submit-two", {
        sequenceId: "moonshot-private-sequence-two",
        payload: { text: followupMessage },
        execution: executionFrom(afterFirst),
      }),
    );
    const secondTerminal = await terminalPromise;
    expect(secondTerminal.params).toMatchObject({
      submissionId: "moonshot-private-sequence-two",
      status: "completed",
      text: "Second answer.",
    });
    expect(result(parseRpcEnvelope(await submissionPromise))).toMatchObject({ status: "admitted" });

    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.moonshot.ai/v1/chat/completions",
      "https://api.moonshot.ai/v1/chat/completions",
    ]);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selectedApiKey}`);
    expect(requests.map(({ body }) => body)).toMatchObject([
      {
        model: selectedModel,
        stream: false,
        thinking: { type: "enabled", keep: "all" },
        max_completion_tokens: 16_384,
        prompt_cache_options: { mode: "implicit", ttl: "1h" },
      },
      {
        model: selectedModel,
        stream: false,
        thinking: { type: "enabled", keep: "all" },
        max_completion_tokens: 16_384,
        prompt_cache_options: { mode: "implicit", ttl: "1h" },
      },
    ]);
    const secondMessages = requests[1]?.body["messages"];
    if (!Array.isArray(secondMessages)) throw new Error("Moonshot follow-up omitted history");
    expect(secondMessages).toMatchObject([
      { role: "user", content: firstMessage },
      { role: "assistant", content: "First answer.", reasoning_content: "First reasoning." },
      { role: "user", content: followupMessage },
    ]);
    expect(JSON.stringify(requests)).not.toContain(selectedApiKey);

    const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = beforeReplay["frame"];
    if (typeof beforeReplayFrame !== "string") throw new Error("snapshot omitted its frame");
    const beforeProjection = object(
      parseControlFrame(new TextEncoder().encode(beforeReplayFrame)).value,
    );
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const beforeSequence = await journal.lastSequence();
    const duplicate = await rpc(client, "client.session.submit", {
      sequenceId: "moonshot-private-sequence-two",
      payload: { text: followupMessage },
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
