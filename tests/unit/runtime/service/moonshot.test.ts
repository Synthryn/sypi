import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const selectedAccount = "moonshot-private-account";
const selectedApiKey = "moonshot-private-key";
const selectedModel = "kimi-k2.6";
const firstMessage = "Use the explicitly selected Kimi API model.";
const followupMessage = "Continue with the same configured history.";
let nextRequestId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `moonshot-private-${++nextRequestId}`, params)),
  );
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

/** A runtime bound to the private Moonshot profile, mutated by its caller after startup. */
async function startMoonshot() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-moonshot-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  onTestFinished(() => rmSync(temporary, { recursive: true, force: true }));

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
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
  });
  onTestFinished(async () => {
    await application.waitForActiveDispatches();
    await application.close();
  });
  mutableSelection.accountId = "later-account";
  mutableSelection.apiKey = "later-key";
  mutableSelection.model = "kimi-k3";
  mutableSettings.thinking = { type: "disabled", keep: null };
  mutableSettings.maxCompletionTokens = 4_096;
  mutableSettings.responseMode = "sse";
  mutableSettings.cacheWriteTtl = "5m";
  Reflect.set(rawProvider, "service", "openai");

  const client = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  onTestFinished(() => client.close());
  const open = async () => object(result(await rpc(client, "client.runtime.open", {})));
  const submit = async (sequenceId: string, text: string) => {
    const { selectionRevision } = await open();
    const terminal = notification(client, "runtime.session.terminal");
    const submission = client.sendFrame(
      encodeRpcRequest("client.session.submit", `${sequenceId}-rpc`, {
        sequenceId,
        payload: { text },
        selectionRevision,
      }),
    );
    expect((await terminal).params).toMatchObject({
      submissionId: sequenceId,
      status: "completed",
    });
    expect(result(parseRpcEnvelope(await submission))).toMatchObject({ status: "admitted" });
    return (await terminal).params;
  };
  return { stateDirectory, client, requests, open, submit };
}

it("a private Moonshot profile preserves configured history across turns", async () => {
  const { client, requests, open, submit } = await startMoonshot();
  const opened = await open();
  expect(opened).toMatchObject({
    providerLabel: "Moonshot personal",
    nextDestination: { status: "configured", family: "chat-completions", model: selectedModel },
  });

  const attemptedOverride = await rpc(client, "client.session.submit", {
    sequenceId: "moonshot-client-override",
    payload: { text: firstMessage },
    selectionRevision: opened["selectionRevision"],
    provider: "responses",
    service: "openai",
    accountId: "untrusted-account",
  });
  expect(attemptedOverride).toMatchObject({
    kind: "response",
    error: { code: -32602 },
  });
  expect(requests).toHaveLength(0);

  expect(await submit("moonshot-private-sequence-one", firstMessage)).toMatchObject({
    text: "First answer.",
  });
  expect(await submit("moonshot-private-sequence-two", followupMessage)).toMatchObject({
    text: "Second answer.",
  });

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
  const secondMessages = withoutRequestContext(requests[1]?.body["messages"]);
  if (!Array.isArray(secondMessages)) throw new Error("Moonshot follow-up omitted history");
  expect(secondMessages).toMatchObject([
    { role: "system" },
    { role: "user", content: firstMessage },
    { role: "assistant", content: "First answer.", reasoning_content: "First reasoning." },
    { role: "user", content: followupMessage },
  ]);
  expect(JSON.stringify(requests)).not.toContain(selectedApiKey);
});

it("a replayed Moonshot submission changes nothing and calls no provider", async () => {
  const { stateDirectory, client, requests, open, submit } = await startMoonshot();
  await submit("moonshot-private-sequence-one", firstMessage);

  const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
  const beforeReplayFrame = beforeReplay["frame"];
  if (typeof beforeReplayFrame !== "string") throw new Error("snapshot omitted its frame");
  const beforeProjection = object(
    parseControlFrame(new TextEncoder().encode(beforeReplayFrame)).value,
  );
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  onTestFinished(() => journal.close());
  const beforeSequence = await journal.lastSequence();
  const duplicate = await rpc(client, "client.session.submit", {
    sequenceId: "moonshot-private-sequence-one",
    payload: { text: firstMessage },
    selectionRevision: beforeReplay["selectionRevision"],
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
});
