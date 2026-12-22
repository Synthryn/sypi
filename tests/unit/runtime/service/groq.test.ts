import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";
import { identityOf, readyExecutionOf } from "./ready-snapshot.fixture.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ControlObject;
}

let requestId = 0;

async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<RpcEnvelope> {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `groq-private-${++requestId}`, params)),
  );
}

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function completion(text: string, reasoning: string): Response {
  return new Response(
    [
      event({
        id: "groq-private-completion",
        object: "chat.completion.chunk",
        created: 1_800_000_000,
        model: "provider-reported-alias",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", reasoning, content: text },
            finish_reason: "stop",
          },
        ],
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
  };
}

it("private groq selection preserves ownership and non-replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-groq-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const requests: CapturedRequest[] = [];
  const selectedFetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    return completion("Groq answer.", "Private reasoning stays out of the display.");
  };
  const provider = {
    label: "Synthetic Groq",
    credentialReference: "credential-groq",
    modelReference: "model-groq",
    selection: {
      accountId: "groq-account-17",
      apiKey: "synthetic-groq-key-17",
      model: "qwen/qwen3.8-27b",
    },
    kind: "chat-completions",
    service: "groq",
    groq: { reasoningEffort: "low" },
    fetcher: selectedFetcher,
  } satisfies PrivateRuntimeProvider;

  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  const terminals: unknown[] = [];
  let journalProbe: OpenJournal | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    Reflect.set(provider, "service", "openai");
    Reflect.set(provider, "groq", { reasoningFormat: "hidden", includeReasoning: false });
    Reflect.set(provider, "fetcher", async () => {
      throw new Error("mutated bootstrap fetcher must not be used");
    });
    Reflect.set(provider.selection, "accountId", "mutated-account");
    Reflect.set(provider.selection, "apiKey", "mutated-key");
    Reflect.set(provider.selection, "model", "mutated-model");

    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind === "notification" && parsed.method === "runtime.session.terminal")
        terminals.push(parsed);
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    readyExecutionOf(opened);
    const identity = identityOf(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("runtime profile id was missing");

    const override = await rpc(client, "client.session.submit", {
      sequenceId: "groq-untrusted-override",
      payload: { text: "Attempt to replace the trusted provider." },
      selectionRevision: opened["selectionRevision"],
      provider: "deepseek",
      accountId: "untrusted-account",
    });
    expect(override).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requests).toHaveLength(0);

    const terminalPromise = notification(client, "runtime.session.terminal");
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "groq-owned-selection",
          payload: { text: "Use the private configured provider." },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal).toMatchObject({
      method: "runtime.session.terminal",
      params: { status: "completed", text: "Groq answer." },
    });
    expect(JSON.stringify(terminal.params)).not.toContain("Private reasoning");
    expect(JSON.stringify(terminal.params)).not.toContain("synthetic-groq-key-17");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer synthetic-groq-key-17");
    expect(requests[0]?.body).toMatchObject({
      model: "qwen/qwen3.8-27b",
      reasoning_format: "parsed",
      reasoning_effort: "low",
    });
    expect(requests[0]?.body).not.toHaveProperty("stream_options");
    expect(requests[0]?.body).not.toHaveProperty("accountId");

    const next = object(result(await rpc(client, "client.runtime.open", {})));
    journalProbe = await openJournal(join(stateDirectory, "journal.sqlite"));
    const scope = {
      identity,
      clientId: "private-user",
      submissionId: "groq-owned-selection",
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
        sequenceId: "groq-owned-selection",
        payload: { text: "Use the private configured provider." },
        selectionRevision: next["selectionRevision"],
      }),
    );
    expect(duplicate).toMatchObject({ status: "admitted" });
    expect(requests).toHaveLength(1);
    expect(terminals).toHaveLength(1);
    expect(await journalProbe.lastSequence()).toBe(beforeDuplicateSequence);
    expect(JSON.stringify(await journalProbe.readSubmission(scope))).toBe(
      JSON.stringify(beforeDuplicateEntry),
    );
    await journalProbe.close();
    journalProbe = undefined;

    const laterTerminalPromise = notification(client, "runtime.session.terminal");
    expect(
      result(
        await rpc(client, "client.session.submit", {
          sequenceId: "groq-later-selection",
          payload: { text: "Continue with the same private Groq account." },
          selectionRevision: next["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    expect(await laterTerminalPromise).toMatchObject({
      params: { status: "completed", text: "Groq answer." },
    });
    expect(requests).toHaveLength(2);
    const laterMessages = requests[1]?.body["messages"];
    if (!Array.isArray(laterMessages)) throw new Error("later Groq request omitted its history");
    expect(laterMessages.find((message) => object(message)["role"] === "assistant")).toMatchObject({
      role: "assistant",
      reasoning: "Private reasoning stays out of the display.",
    });

    journalProbe = await openJournal(join(stateDirectory, "journal.sqlite"));
    const laterScope = { ...scope, submissionId: "groq-later-selection" };
    const requestCut = await journalProbe.conversation.readRequestCut(
      { ...laterScope, profileId },
      "__sypi_chat_completions_file_loop_round_1__",
    );
    const assistant = requestCut?.records.find((record) => record.kind === "assistant-message");
    expect(requestCut).toMatchObject({
      providerId: "groq-chat-completions",
      accountBindingId: "groq-account-17",
    });
    expect(assistant).toMatchObject({
      provider: {
        providerId: "groq-chat-completions",
        accountBindingId: "groq-account-17",
        opaque: { reasoning: "Private reasoning stays out of the display." },
      },
    });
  } finally {
    await client?.close();
    await journalProbe?.close();
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});
