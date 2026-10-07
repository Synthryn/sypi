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

const accountId = "coreweave-account";
const apiKey = "synthetic-coreweave-key";
const model = "synthetic-coreweave-model";
const sequenceId = "coreweave-submission";
const prompt = "Answer using the selected CoreWeave project.";
const answer = "The selected project response.";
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
    await client.sendFrame(encodeRpcRequest(method, `coreweave-${++nextRequestId}`, params)),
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

function completion(): Response {
  return new Response(
    JSON.stringify({
      id: "coreweave-private-completion",
      object: "chat.completion",
      created: 1_800_000_310,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: answer },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("private CoreWeave projects preserve receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-coreweave-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const requests: CapturedRequest[] = [];
  const coreweave = { team: "team-310", project: "project-310" };
  const selected = { accountId, apiKey, model };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "coreweave",
    coreweave,
    label: "Synthetic CoreWeave",
    credentialReference: "coreweave-credential-reference",
    modelReference: "coreweave-model-reference",
    selection: selected,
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
    Reflect.set(provider, "service", "openai");
    Reflect.set(coreweave, "project", "mutated-project");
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
      encodeRpcRequest("client.session.submit", "coreweave-submit", {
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
      url: "https://api.inference.wandb.ai/v1/chat/completions",
      redirect: "manual",
    });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(requests[0]?.headers.get("accept")).toBe("application/json");
    expect(requests[0]?.headers.get("openai-project")).toBe("team-310/project-310");
    expect(requests[0]?.body).toMatchObject({ model, stream: false });
    expect(JSON.stringify(requests[0]?.body)).not.toContain(apiKey);

    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const identityFields = object(object(terminal.params)["identity"]);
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
    const history = await journal.conversation.readRequestCut(
      { ...scope, profileId },
      "__sypi_chat_completions_file_loop_round_1__",
    );
    expect(history).toMatchObject({
      providerId: expect.stringMatching(/^coreweave-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: accountId,
    });
    expect(JSON.stringify(history)).not.toContain(apiKey);
    const receipt = await journal.readSubmission(scope);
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
    const frame = reopened["frame"];
    if (typeof frame !== "string") throw new Error("runtime snapshot omitted its replay frame");
    const beforeReplay = parseControlFrame(new TextEncoder().encode(frame)).value;
    const nextExecution = executionFrom(reopened);
    const lastSequence = await journal.lastSequence();
    const duplicate = await client.sendFrame(
      encodeRpcRequest("client.session.submit", "coreweave-duplicate", {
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
