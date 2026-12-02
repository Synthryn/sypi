import { object, result } from "../../../helpers/service-provider-rpc.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const accountId = "openrouter-service-account";
const apiKey = "openrouter-service-key";
const model = "anthropic/claude-test";
const sequenceId = "openrouter-service-submit";
let nextRequestId = 0;

async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await client.sendFrame(
      encodeRpcRequest(method, `openrouter-service-${++nextRequestId}`, params),
    ),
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

function notification(
  client: PrivateLocalConnection,
  method: string,
): Promise<Extract<RpcEnvelope, { readonly kind: "notification" }>> {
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

it("private OpenRouter choices preserve receipts and replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-openrouter-service-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  writeFileSync(join(workspaceDirectory, "note.txt"), "fixture workspace\n");

  const mutableSelection = { accountId, apiKey, model };
  const mutableSettings: {
    only: string[];
    dataCollection: "allow" | "deny";
    allowFallbacks: boolean;
  } = {
    only: ["anthropic"],
    dataCollection: "deny",
    allowFallbacks: false,
  };
  const requests: {
    readonly url: string;
    readonly redirect: RequestInit["redirect"];
    readonly authorization: string | null;
    readonly body: ControlObject;
  }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string")
      throw new Error("OpenRouter request body was not serialized");
    requests.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      redirect: init.redirect,
      authorization: new Headers(init.headers).get("authorization"),
      body: object(JSON.parse(init.body)),
    });
    return new Response(
      JSON.stringify({
        id: "gen-openrouter-service",
        object: "chat.completion",
        created: 1_800_000_303,
        model: "anthropic/claude-reported",
        system_fingerprint: null,
        openrouter_metadata: {
          attempt: 1,
          endpoints: {
            available: [
              { model: "anthropic/claude-reported", provider: "Anthropic", selected: true },
            ],
            total: 1,
          },
          generation_time: 3,
          is_byok: false,
          requested: model,
          strategy: "direct",
          summary: "available=1, selected=Anthropic",
        },
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Private OpenRouter response." },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 8,
          completion_tokens: 5,
          total_tokens: 13,
          completion_tokens_details: { reasoning_tokens: 2 },
          prompt_tokens_details: { cached_tokens: 1 },
          cost: 0.00012,
        },
      }),
      { headers: { "content-type": "application/json; charset=utf-8" } },
    );
  };
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    service: "openrouter",
    openrouter: mutableSettings,
    label: "Private OpenRouter",
    credentialReference: "openrouter-service-credential-reference",
    modelReference: "openrouter-service-model-reference",
    selection: mutableSelection,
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
    });
    mutableSelection.accountId = "later-account";
    mutableSelection.apiKey = "later-key";
    mutableSelection.model = "later-model";
    mutableSettings.only[0] = "google";
    mutableSettings.dataCollection = "allow";
    mutableSettings.allowFallbacks = true;
    client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const opened = object(result(await rpc(client, "client.runtime.open", {})));
    executionFrom(opened);
    const profileId = object(opened["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("private runtime profile id was missing");
    const terminalPromise = notification(client, "runtime.session.terminal");
    const submission = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "openrouter-service-first", {
          sequenceId,
          payload: { text: "Use the captured private route." },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    );
    expect(result(submission)).toMatchObject({ status: "admitted" });
    const terminal = await terminalPromise;
    expect(terminal.params).toMatchObject({
      submissionId: sequenceId,
      status: "completed",
      text: "Private OpenRouter response.",
    });
    const terminalSnapshot = object(object(terminal.params)["snapshot"]);
    const transcript = terminalSnapshot["transcript"];
    if (!Array.isArray(transcript)) throw new Error("terminal snapshot omitted saved transcript");
    expect(transcript).toContainEqual(
      expect.objectContaining({
        status: "completed",
        content: "Private OpenRouter response.",
      }),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://openrouter.ai/api/v1/chat/completions",
      redirect: "manual",
      authorization: `Bearer ${apiKey}`,
      body: {
        model,
        stream: false,
        provider: { only: ["anthropic"], data_collection: "deny", allow_fallbacks: false },
      },
    });
    expect(requests[0]?.body).not.toHaveProperty("models");
    expect(requests[0]?.body).not.toHaveProperty("plugins");
    expect(requests[0]?.body).not.toHaveProperty("stream_options");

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
      throw new Error("private runtime notification omitted its history identity");
    }
    const scope = {
      identity: { runtimeId, historyId, sessionId } satisfies EventHistoryIdentity,
      clientId: "private-user",
      profileId,
      submissionId: sequenceId,
    };
    const history = await journal.conversation.readRequestCut(
      scope,
      "__sypi_chat_completions_file_loop_round_1__",
    );
    expect(history).toMatchObject({
      providerId: expect.stringMatching(/^openrouter-chat-completions:[a-f0-9]{64}$/u),
      accountBindingId: accountId,
      records: [{ kind: "user-message", content: { text: "Use the captured private route." } }],
    });
    expect(history?.records).toHaveLength(1);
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

    const beforeReplay = object(result(await rpc(client, "client.runtime.open", {})));
    const beforeReplayFrame = beforeReplay["frame"];
    if (typeof beforeReplayFrame !== "string") throw new Error("runtime omitted replay snapshot");
    const journalSequence = await journal.lastSequence();
    const duplicate = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "openrouter-service-duplicate", {
          sequenceId,
          payload: { text: "Use the captured private route." },
          selectionRevision: beforeReplay["selectionRevision"],
        }),
      ),
    );
    expect(result(duplicate)).toMatchObject({ status: "admitted" });
    const afterReplay = object(result(await rpc(client, "client.runtime.open", {})));
    expect(afterReplay["frame"]).toBe(beforeReplayFrame);
    expect(await journal.lastSequence()).toBe(journalSequence);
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
