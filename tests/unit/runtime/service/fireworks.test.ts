import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";
import { identityOf, readyExecutionOf } from "./ready-snapshot.fixture.ts";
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
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
  readonly redirect: string | undefined;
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

/** A runtime bound to the private Fireworks selection, mutated by its caller after startup. */
async function startFireworks() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-fireworks-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  onTestFinished(() => rmSync(temporary, { recursive: true, force: true }));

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

  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
  });
  onTestFinished(async () => {
    await application.waitForActiveDispatches();
    await application.close();
  });
  Reflect.set(provider, "service", "openai");
  Reflect.set(provider, "fireworks", { reasoningEffort: false, reasoningHistory: "disabled" });
  Reflect.set(provider, "fetcher", async () => {
    throw new Error("mutated bootstrap fetcher must not be used");
  });
  Reflect.set(provider.selection, "accountId", "mutated-account");
  Reflect.set(provider.selection, "apiKey", "mutated-key");
  Reflect.set(provider.selection, "model", "mutated-model");

  const client = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  onTestFinished(() => client.close());
  const terminals: unknown[] = [];
  client.onFrame((frame) => {
    const parsed = parseRpcEnvelope(frame);
    if (parsed.kind === "notification" && parsed.method === "runtime.session.terminal")
      terminals.push(parsed);
  });
  const opened = object(result(await rpc(client, "client.runtime.open", {})));
  const open = async () => object(result(await rpc(client, "client.runtime.open", {})));
  /** Submits one turn and resolves with its terminal notification. */
  const turn = async (sequenceId: string, text: string) => {
    const { selectionRevision } = await open();
    const terminal = notification(client, "runtime.session.terminal");
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId,
          payload: { text },
          selectionRevision,
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    return terminal;
  };
  const journal = async () => {
    const probe = await openJournal(join(stateDirectory, "journal.sqlite"));
    onTestFinished(() => probe.close());
    return probe;
  };
  return { client, requests, terminals, opened, open, turn, journal };
}

it("a private Fireworks turn uses the owned selection and refuses client overrides", async () => {
  const { client, requests, opened, turn } = await startFireworks();
  readyExecutionOf(opened);

  const override = await rpc(client, "client.session.submit", {
    sequenceId: "fireworks-untrusted-override",
    payload: { text: "Attempt to replace the trusted provider." },
    selectionRevision: opened["selectionRevision"],
    provider: "deepseek",
    accountId: "untrusted-account",
  });
  expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
  expect(requests).toHaveLength(0);

  const terminal = await turn("fireworks-owned-selection", "Use the private configured provider.");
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
});

it("a repeated Fireworks submission id does not call the provider again", async () => {
  const { client, requests, terminals, opened, open, turn, journal } = await startFireworks();
  await turn("fireworks-owned-selection", "Use the private configured provider.");
  expect(requests).toHaveLength(1);

  const journalProbe = await journal();
  const scope = {
    identity: identityOf(opened),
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
      selectionRevision: (await open())["selectionRevision"],
    }),
  );
  expect(duplicate).toMatchObject({ status: "admitted" });
  expect(requests).toHaveLength(1);
  expect(terminals).toHaveLength(1);
  expect(await journalProbe.lastSequence()).toBe(beforeDuplicateSequence);
  expect(JSON.stringify(await journalProbe.readSubmission(scope))).toBe(
    JSON.stringify(beforeDuplicateEntry),
  );
  // A wrongly redispatched duplicate runs in order before the next turn, so that turn settles it.
  await turn("fireworks-after-duplicate", "Run after the duplicate.");
  expect(requests).toHaveLength(2);
  expect(terminals).toHaveLength(2);
});

it("a Fireworks follow-up replays the reasoning history under the same account binding", async () => {
  const { requests, opened, turn, journal } = await startFireworks();
  const profileId = object(opened["profile"])["id"];
  if (typeof profileId !== "string") throw new Error("runtime profile id was missing");
  await turn("fireworks-owned-selection", "Use the private configured provider.");
  expect(
    await turn("fireworks-later-selection", "Continue with the same private Fireworks account."),
  ).toMatchObject({ params: { status: "completed", text: "Fireworks answer." } });
  expect(requests).toHaveLength(2);
  const laterMessages = requests[1]?.body["messages"];
  if (!Array.isArray(laterMessages)) throw new Error("later Fireworks request omitted its history");
  expect(laterMessages.find((message) => object(message)["role"] === "assistant")).toMatchObject({
    role: "assistant",
    reasoning_content: "Private reasoning stays out of the display.",
  });

  const journalProbe = await journal();
  const laterScope = {
    identity: identityOf(opened),
    clientId: "private-user",
    submissionId: "fireworks-later-selection",
  };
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
});
