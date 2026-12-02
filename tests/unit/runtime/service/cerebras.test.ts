import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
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

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

function event(choice: ControlObject, id: string): string {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [choice],
  })}\n\n`;
}

function stream(events: readonly string[]): Response {
  return new Response([...events, "data: [DONE]\n\n"].join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function captureRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): CapturedRequest {
  if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
  return {
    url: requestUrl(input),
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

const noopUnsubscribe = (): void => undefined;
let rpcSequence = 0;

async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<RpcEnvelope> {
  return parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `cerebras-service-${++rpcSequence}`, params)),
  );
}

function result(envelope: RpcEnvelope): ControlObject {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return object(envelope.result);
}

function executionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const recent = projection["recent"];
  if (!Array.isArray(recent) || recent.length === 0) {
    throw new Error("runtime snapshot omitted its latest event");
  }
  const eventEnvelope = object(object(recent.at(-1))["event"]);
  if (
    eventEnvelope["kind"] !== "submission.accepted" ||
    eventEnvelope["disposition"] !== "started" ||
    eventEnvelope["execution"] === null
  ) {
    throw new Error("runtime snapshot did not end with a ready execution");
  }
  const execution = object(eventEnvelope["execution"]);
  const state = object(projection["state"]);
  const submissions = state["submissions"];
  if (!Array.isArray(submissions)) throw new Error("runtime snapshot omitted submissions");
  const matching = submissions
    .map(object)
    .find((item) => item["submissionId"] === eventEnvelope["submissionId"]);
  if (!matching || matching["terminal"] !== null || matching["disposition"] !== "started") {
    throw new Error("runtime snapshot omitted its latest ready submission");
  }
  return execution;
}

function waitForTerminal(
  client: PrivateLocalConnection,
  submissionId: string,
): Promise<ControlObject> {
  return new Promise((resolve, reject) => {
    let unsubscribe = noopUnsubscribe;
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("private runtime terminal notification timed out"));
    }, 4_000);
    unsubscribe = client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind !== "notification" || parsed.method !== "runtime.session.terminal") return;
      const params = object(parsed.params);
      if (params["submissionId"] !== submissionId) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(params);
    });
  });
}

async function closeRuntime(
  client: PrivateLocalConnection | undefined,
  application: PrivateRuntimeApplication | undefined,
): Promise<void> {
  await client?.close().catch(() => undefined);
  if (application) {
    await application.waitForActiveDispatches();
    await application.close();
  }
}

it("private cerebras selection preserves ownership and non-replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cerebras-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  const file = join(workspaceDirectory, "allowed", "notes.txt");
  const fileText = "A read-only file for the selected Cerebras account.\n";
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  writeFileSync(file, fileText);

  const requests: CapturedRequest[] = [];
  const settings = { reasoningEffort: "low" as const, clearThinking: true };
  const selection = {
    accountId: "cerebras-account-fixture",
    apiKey: "cerebras-private-fixture-key",
    model: "qwen-3.8-27b",
  };
  const fetcher: typeof fetch = async (input, init) => {
    requests.push(captureRequest(input, init));
    if (requests.length === 1) {
      return stream([
        event(
          {
            index: 0,
            delta: {
              role: "assistant",
              reasoning: "Read the file, then ",
              content: "I will inspect it.",
              tool_calls: [
                {
                  index: 0,
                  id: "private-cerebras-read",
                  type: "function",
                  function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
          "cerebras-private-tool-round",
        ),
      ]);
    }
    if (requests.length === 2) {
      return stream([
        event(
          {
            index: 0,
            delta: { reasoning: "The read succeeded.", content: "The file is unchanged." },
            finish_reason: "stop",
          },
          "cerebras-private-final",
        ),
      ]);
    }
    throw new Error("completed Cerebras submission was unexpectedly replayed");
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "cerebras",
    cerebras: settings,
    label: "Synthetic Cerebras",
    credentialReference: "fixture-cerebras-credential",
    modelReference: "fixture-cerebras-model",
    selection,
    fetcher,
    toolDescriptions: { read: "Read the one permitted fixture file." },
  };
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "read-only", directory: "allowed", operations: ["read"] }],
    });
    Reflect.set(provider, "service", "deepseek");
    Reflect.set(provider, "fetcher", async () => {
      throw new Error("mutated provider fetcher was selected");
    });
    Reflect.set(settings, "reasoningEffort", "high");
    Reflect.set(settings, "clearThinking", false);
    Reflect.set(selection, "accountId", "mutated-account");
    Reflect.set(selection, "apiKey", "mutated-key");
    Reflect.set(selection, "model", "mutated-model");

    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = result(await rpc(client, "client.runtime.open", {}));
    // File reads require explicit consent; configured grants alone do not supply it.
    await confirmReadConsent(
      stateDirectory,
      workspaceDirectory,
      ((opened as Record<string, unknown>)["profile"] as { id: string }).id,
    );
    executionOf(opened);
    const submit = {
      sequenceId: "cerebras-private-selection",
      payload: { text: "Read the fixture file." },
      selectionRevision: opened["selectionRevision"],
    };
    const terminal = waitForTerminal(client, submit.sequenceId);
    expect(result(await rpc(client, "client.session.submit", submit))).toMatchObject({
      status: "admitted",
    });
    expect(await terminal).toMatchObject({ status: "completed", text: "The file is unchanged." });

    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.cerebras.ai/v1/chat/completions",
      "https://api.cerebras.ai/v1/chat/completions",
    ]);
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer cerebras-private-fixture-key",
      "Bearer cerebras-private-fixture-key",
    ]);
    expect(requests.map(({ body }) => body["model"])).toEqual(["qwen-3.8-27b", "qwen-3.8-27b"]);
    expect(requests.map(({ body }) => body["reasoning_effort"])).toEqual(["low", "low"]);
    expect(requests.map(({ body }) => body["clear_thinking"])).toEqual([true, true]);
    expect(requests.map(({ body }) => body["reasoning_format"])).toEqual(["parsed", "parsed"]);
    expect(requests[0]?.body).not.toHaveProperty("stream_options");
    expect(readFileSync(file, "utf8")).toBe(fileText);

    const duplicate = await rpc(client, "client.session.submit", submit);
    expect(duplicate.kind).toBe("response");
    expect(requests).toHaveLength(2);
    const afterDuplicate = result(await rpc(client, "client.runtime.open", {}));
    const transcript = afterDuplicate["transcript"];
    if (!Array.isArray(transcript)) throw new Error("runtime view omitted its transcript");
    expect(transcript).toMatchObject([
      { kind: "user", status: "completed", content: "Read the fixture file." },
      // The text said before the tool call stays in order, then the retained read result.
      { kind: "assistant", content: "I will inspect it." },
      { kind: "tool" },
      { kind: "assistant", status: "completed", content: "The file is unchanged." },
    ]);
    expect(readFileSync(file, "utf8")).toBe(fileText);
  } finally {
    await closeRuntime(client, application);
    rmSync(temporary, { recursive: true, force: true });
  }
});
