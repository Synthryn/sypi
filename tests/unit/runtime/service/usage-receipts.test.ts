import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { UsageProvider } from "../../../../packages/runtime/src/usage/reported.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

const initial = "usage input note\n";
const replacement = "usage approved edit\n";
const revision = `sha256:${createHash("sha256").update(initial).digest("hex")}`;
const tools = [
  { id: "usage-read", name: "read", input: { path: "allowed/note.txt" } },
  {
    id: "usage-edit",
    name: "edit",
    input: { path: "allowed/note.txt", expectedRevision: revision, replacement },
  },
];
function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}
function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}
function data(fields: ControlObject): string {
  return `data: ${JSON.stringify(fields)}\n\n`;
}
function sse(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
function header(name: string, value: string): Uint8Array {
  const n = new TextEncoder().encode(name),
    v = new TextEncoder().encode(value);
  const bytes = new Uint8Array(4 + n.length + v.length);
  bytes[0] = n.length;
  bytes.set(n, 1);
  bytes[n.length + 1] = 7;
  new DataView(bytes.buffer).setUint16(n.length + 2, v.length, false);
  bytes.set(v, n.length + 4);
  return bytes;
}
function eventFrame(type: string, payload: ControlObject): Uint8Array {
  const headers = [
    header(":message-type", "event"),
    header(":event-type", type),
    header(":content-type", "application/json"),
  ];
  const size = headers.reduce((sum, bytes) => sum + bytes.length, 0);
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const bytes = new Uint8Array(16 + size + body.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length, false);
  view.setUint32(4, size, false);
  view.setUint32(8, crc32(bytes.subarray(0, 8)), false);
  let offset = 12;
  for (const h of headers) {
    bytes.set(h, offset);
    offset += h.length;
  }
  bytes.set(body, offset);
  view.setUint32(bytes.length - 4, crc32(bytes.subarray(0, bytes.length - 4)), false);
  return bytes;
}
function providerResponse(provider: UsageProvider, round: number): Response {
  const toolRound = round === 1;
  if (provider === "responses") {
    const output: ControlObject[] = toolRound
      ? tools.map((tool) => ({
          id: tool.id + "-item",
          type: "function_call",
          call_id: tool.id,
          name: tool.name,
          arguments: JSON.stringify(tool.input),
        }))
      : [
          {
            id: "usage-text",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "Edited." }],
          },
        ];
    let body = "";
    output.forEach((item, index) => {
      const id = item["id"];
      if (item["type"] === "function_call") {
        body += event("response.output_item.added", {
          response_id: "usage-response",
          output_index: index,
          item: { ...item, arguments: "" },
        });
        body += event("response.function_call_arguments.delta", {
          response_id: "usage-response",
          output_index: index,
          item_id: id,
          delta: item["arguments"],
        });
        body += event("response.function_call_arguments.done", {
          response_id: "usage-response",
          output_index: index,
          item_id: id,
          arguments: item["arguments"],
        });
      } else {
        body += event("response.output_item.added", {
          response_id: "usage-response",
          output_index: index,
          item: { id, type: "message", role: "assistant", content: [] },
        });
        body += event("response.output_text.done", {
          response_id: "usage-response",
          output_index: index,
          content_index: 0,
          item_id: id,
          text: "Edited.",
        });
      }
      body += event("response.output_item.done", {
        response_id: "usage-response",
        output_index: index,
        item,
      });
    });
    return sse(
      body +
        event("response.completed", {
          response_id: "usage-response",
          response: {
            id: "usage-response",
            status: "completed",
            output,
            usage: {
              input_tokens: 19,
              output_tokens: 0,
              total_tokens: 19,
              input_tokens_details: { cached_tokens: 3 },
              debug: "discard-private-key",
            },
          },
        }),
    );
  }
  if (provider === "messages") {
    const usage = toolRound
      ? { input_tokens: 19, output_tokens: 0, cache_read_input_tokens: 3 }
      : undefined;
    let body = event("message_start", {
      message: {
        id: "usage-message",
        type: "message",
        role: "assistant",
        model: "usage-model",
        content: [],
        ...(usage ? { usage } : {}),
      },
    });
    const blocks = toolRound
      ? tools.map((tool) => ({ type: "tool_use", id: tool.id, name: tool.name, input: tool.input }))
      : [{ type: "text", text: "Edited." }];
    blocks.forEach((block, index) => {
      body += event("content_block_start", { index, content_block: block });
      body += event("content_block_stop", { index });
    });
    return sse(
      body +
        event("message_delta", {
          delta: { stop_reason: toolRound ? "tool_use" : "end_turn", stop_sequence: null },
          ...(usage ? { usage } : {}),
        }) +
        event("message_stop", {}),
    );
  }
  if (provider === "generate-content")
    return sse(
      data({
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: toolRound
                ? tools.map((tool) => ({
                    functionCall: { id: tool.id, name: tool.name, args: tool.input },
                  }))
                : [{ text: "Bounded reply." }],
            },
            finishReason: toolRound ? "STOP" : "MAX_TOKENS",
          },
        ],
        usageMetadata: {
          promptTokenCount: 19,
          candidatesTokenCount: 0,
          totalTokenCount: 19,
          cachedContentTokenCount: 3,
        },
      }),
    );
  if (provider === "chat-completions") {
    const choice = {
      index: 0,
      delta: toolRound
        ? {
            tool_calls: tools.map((tool, index) => ({
              index,
              id: tool.id,
              type: "function",
              function: { name: tool.name, arguments: JSON.stringify(tool.input) },
            })),
          }
        : { role: "assistant", content: "Edited." },
      finish_reason: toolRound ? "tool_calls" : "stop",
    };
    return sse(
      data({
        id: "usage-chat",
        object: "chat.completion.chunk",
        created: 1,
        model: "usage-model",
        choices: [choice],
        usage: {
          prompt_tokens: 19,
          completion_tokens: 0,
          total_tokens: 19,
          prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 0 },
        },
      }) + "data: [DONE]\n\n",
    );
  }
  const frames = [eventFrame("messageStart", { role: "assistant" })];
  if (toolRound)
    tools.forEach((tool, contentBlockIndex) => {
      frames.push(
        eventFrame("contentBlockStart", {
          contentBlockIndex,
          start: { toolUse: { toolUseId: tool.id, name: tool.name } },
        }),
        eventFrame("contentBlockDelta", {
          contentBlockIndex,
          delta: { toolUse: { input: JSON.stringify(tool.input) } },
        }),
        eventFrame("contentBlockStop", { contentBlockIndex }),
      );
    });
  else
    frames.push(
      eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Edited." } }),
      eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    );
  frames.push(
    eventFrame("messageStop", { stopReason: toolRound ? "tool_use" : "end_turn" }),
    eventFrame("metadata", {
      usage: { inputTokens: 19, outputTokens: 0, totalTokens: 19, cacheReadInputTokens: 3 },
    }),
  );
  const bytes = new Uint8Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    bytes.set(frame, offset);
    offset += frame.length;
  }
  return new Response(bytes, { headers: { "content-type": "application/vnd.amazon.eventstream" } });
}
let nextId = 0;
async function rpc(connection: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await connection.sendFrame(encodeRpcRequest(method, `usage-${++nextId}`, params)),
  );
}
function result(value: ReturnType<typeof parseRpcEnvelope>): ControlObject {
  if (value.kind !== "response" || "error" in value) throw new Error("request failed");
  return object(value.result);
}
function waitNotice(connection: PrivateLocalConnection, method: string): Promise<ControlObject> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`missing ${method}`));
    }, 2500);
    const unsubscribe = connection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === method) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(object(notice.params));
      }
    });
  });
}

it("trusted usage readback binds all native request receipts without replay", async () => {
  for (const providerKind of [
    "responses",
    "messages",
    "generate-content",
    "bedrock-converse",
    "chat-completions",
  ] as const) {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), `sypi-usage-${providerKind}-`));
    const stateDirectory = join(temporary, "state"),
      workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
    writeFileSync(join(workspaceDirectory, "allowed/note.txt"), initial);
    let requests = 0;
    const fetcher: typeof fetch = async () => {
      requests++;
      if (requests > 2) throw new Error("provider replayed");
      return providerResponse(providerKind, requests);
    };
    const base = {
      label: "Usage provider",
      credentialReference: "usage-credential",
      modelReference: "usage-model-reference",
      selection: {
        accountId: "usage-account",
        apiKey: "synthetic-private-key",
        model: "usage-model",
      },
      fetcher,
    };
    const provider: PrivateRuntimeProvider =
      providerKind === "bedrock-converse"
        ? {
            ...base,
            kind: providerKind,
            maxOutputTokens: 32,
            selection: { ...base.selection, region: "us-east-1" },
          }
        : providerKind === "messages" || providerKind === "generate-content"
          ? { ...base, kind: providerKind, maxOutputTokens: 32 }
          : { ...base, kind: providerKind };
    let application: PrivateRuntimeApplication | undefined;
    const clients: PrivateLocalConnection[] = [];
    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        grants: [{ id: "usage-files", directory: "allowed", operations: ["read", "edit"] }],
      });
      const connect = async (principal: "user" | "model" | "plugin") => {
        const runtime = required(application, "active runtime");
        const client = await connectPrivateLocalService({
          socketPath: runtime.socketPath,
          credentialPath: runtime.credentialPaths[principal],
        });
        clients.push(client);
        return client;
      };
      const user = await connect("user"),
        control = await connect("user"),
        model = await connect("model"),
        plugin = await connect("plugin");
      const opened = result(await rpc(user, "client.runtime.open", {}));
      const profileId = object(opened["profile"])["id"];
      if (typeof profileId !== "string") throw new Error("missing profile");
      const sessionId = object(opened["session"])["id"];
      if (typeof sessionId !== "string") throw new Error("missing session");
      await confirmReadConsent(stateDirectory, workspaceDirectory, profileId);
      const submissionId = "usage-native-submission";
      for (const denied of [model, plugin])
        expect(
          await rpc(denied, "client.session.usage.get", { sessionId, submissionId }),
        ).toMatchObject({ kind: "response", error: { code: -32001 } });
      expect(
        await rpc(user, "client.session.usage.get", {
          sessionId,
          submissionId,
          identity: {},
        }),
      ).toMatchObject({ kind: "response", error: { code: -32602 } });
      const peer = createRemoteProfilePeer(control);
      expect(await peer.getSessionUsage(sessionId, "missing-submission")).toMatchObject({
        status: "unknown",
        calls: [],
      });
      const usagePromise = waitNotice(user, "runtime.session.usage"),
        terminalPromise = waitNotice(user, "runtime.session.terminal"),
        approvalPromise = waitNotice(user, "runtime.approval.pending");
      for (const notice of [usagePromise, terminalPromise, approvalPromise])
        void notice.catch(() => undefined);
      const submitPromise = rpc(user, "client.session.submit", {
        sequenceId: submissionId,
        payload: { text: "Read then edit the permitted note." },
        selectionRevision: opened["selectionRevision"],
      });
      void submitPromise.catch(() => undefined);
      const approval = await approvalPromise;
      expect(
        await rpc(control, "client.approval.decide", { approval, decision: "allow-once" }),
      ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
      expect(result(await submitPromise)).toMatchObject({ status: "admitted" });
      const terminal = await terminalPromise,
        transient = await usagePromise;
      expect(terminal["status"]).toBe(providerKind === "generate-content" ? "failed" : "completed");
      expect(requests).toBe(2);
      expect(readFileSync(join(workspaceDirectory, "allowed/note.txt"), "utf8")).toBe(replacement);
      const live = await peer.getSessionUsage(sessionId, submissionId);
      // The read-back receipt carries the finish time; the live usage notice does not.
      expect(live.calls.length).toBeGreaterThan(0);
      expect(live.calls.every((entry) => typeof entry.call["finishedAtMs"] === "number")).toBe(
        true,
      );
      expect(
        live.calls.map(
          ({
            call: { finishedAtMs: _finished, startedAtMs: _sent, firstTokenAtMs: _first, ...call },
          }) => call,
        ),
      ).toEqual(transient["calls"]);
      // Every call was timed from its send, so the read-back can tell a slow start from a slow answer.
      expect(live.calls.every((entry) => typeof entry.call["startedAtMs"] === "number")).toBe(true);
      expect(live.status).toBe(providerKind === "messages" ? "unknown" : "available");
      expect(live.calls).toHaveLength(2);
      expect(required(live.calls[0], "first native usage call").outcome).toBe("completed");
      const second = required(live.calls[1], "second native usage call");
      expect(second.outcome).toBe(providerKind === "generate-content" ? "failed" : "completed");
      expect(second).toMatchObject(
        providerKind === "messages"
          ? {
              usageStatus: "unknown",
              call: { inputTokens: null, outputTokens: null },
            }
          : { usageStatus: "available" },
      );
      const receiptFiles = readdirSync(join(stateDirectory, "usage-receipts"));
      expect(receiptFiles).toHaveLength(2);
      const persistedCalls = receiptFiles.map((file) => {
        const receipt: unknown = JSON.parse(
          readFileSync(join(stateDirectory, "usage-receipts", file), "utf8"),
        );
        return object(receipt)["effectId"];
      });
      expect(new Set(persistedCalls)).toEqual(new Set(live.calls.map((entry) => entry.effectId)));
      for (const file of receiptFiles) {
        const bytes = readFileSync(join(stateDirectory, "usage-receipts", file), "utf8");
        expect(bytes).not.toContain("synthetic-private-key");
        expect(bytes).not.toContain("discard-private-key");
        expect(bytes).not.toContain("Read then edit");
      }
      for (const client of clients.splice(0)) await client.close();
      await application.close();
      application = undefined;
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        grants: [],
      });
      const reopened = await connect("user");
      const restored = await createRemoteProfilePeer(reopened).getSessionUsage(
        sessionId,
        submissionId,
      );
      expect(restored).toEqual(live);
      expect(requests).toBe(2);
    } finally {
      for (const client of clients) await client.close();
      await application?.waitForActiveDispatches();
      await application?.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}, 20_000);

it("saved usage and history reopen across client instances of the same user", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-owner-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let requests = 0;
  const provider: PrivateRuntimeProvider = {
    label: "Saved owner provider",
    credentialReference: "owner-credential",
    modelReference: "owner-model",
    selection: { accountId: "owner-account", apiKey: "synthetic-key", model: "owner-model" },
    fetcher: async () => {
      requests++;
      return providerResponse("responses", 2);
    },
  };
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    let profileId = "";
    let sessionId = "";
    for (const clientInstanceId of ["private-user", "owner-instance-a", "owner-instance-b"]) {
      const client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
        clientInstanceId,
      });
      clients.push(client);
      const opened = result(await rpc(client, "client.runtime.open", {}));
      profileId = object(opened["profile"])["id"] as string;
      sessionId = object(opened["session"])["id"] as string;
      const terminal = waitNotice(client, "runtime.session.terminal");
      void terminal.catch(() => undefined);
      expect(
        result(
          await rpc(client, "client.session.submit", {
            sequenceId: clientInstanceId,
            payload: { text: `Question from ${clientInstanceId}` },
            selectionRevision: opened["selectionRevision"],
          }),
        ),
      ).toMatchObject({ status: "admitted" });
      expect(await terminal).toMatchObject({ status: "completed" });
    }
    for (const client of clients.splice(0)) await client.close();
    await application.close();
    application = undefined;
    const identity = {
      runtimeId: `private-${createHash("sha256").update(realpathSync(stateDirectory)).digest("hex").slice(0, 32)}`,
      historyId: "private-history-v1",
      sessionId,
    };
    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      for (const foreignIdentity of [
        { ...identity, runtimeId: "foreign-user-runtime" },
        { ...identity, historyId: "foreign-user-history" },
      ]) {
        await journal.admit({
          scope: {
            identity: foreignIdentity,
            clientId: "owner-instance-a",
            submissionId: "foreign-request",
          },
          payload: { text: "Foreign private content" },
        });
      }
      expect(await journal.readUserSubmission(identity, "foreign-request")).toBeUndefined();
      expect(
        (await journal.discoverSubmissions(identity, null)).submissions.map(
          (entry) => entry.scope.clientId,
        ),
      ).toEqual(["private-user", "owner-instance-a", "owner-instance-b"]);
    } finally {
      await journal.close();
    }
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const reopened = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "owner-instance-c",
    });
    clients.push(reopened);
    await rpc(reopened, "client.runtime.open", {});
    const expected = ["private-user", "owner-instance-a", "owner-instance-b"];
    for (const method of [
      "client.session.usage.requests.list",
      "client.session.usage.requests.page",
    ]) {
      const catalog = result(await rpc(reopened, method, { sessionId }));
      expect(
        (catalog["requests"] as ControlObject[])
          .map((entry) => entry["submissionId"] as string)
          .toSorted((left, right) => left.localeCompare(right)),
      ).toEqual(expected.toSorted((left, right) => left.localeCompare(right)));
    }
    for (const submissionId of expected) {
      expect(
        result(await rpc(reopened, "client.session.usage.get", { sessionId, submissionId })),
      ).toMatchObject({ status: "available", calls: [{ outcome: "completed" }] });
      expect(
        result(
          await rpc(reopened, "client.session.recorded.messages.page", {
            sessionId,
            submissionId,
          }),
        ),
      ).toMatchObject({ status: "available", submissionId });
    }
    expect(
      result(await rpc(reopened, "client.session.recorded.admissions.page", { sessionId }))[
        "admissions"
      ],
    ).toHaveLength(3);
    expect(
      result(await rpc(reopened, "client.session.recorded.preview", { sessionId })),
    ).toMatchObject({ submissionId: "owner-instance-b", status: "available" });
    expect(
      result(
        await rpc(reopened, "client.session.recorded.filtered.page", {
          filter: { profileId, recovery: null },
        }),
      )["sessions"],
    ).toMatchObject([{ submissionId: "owner-instance-b" }]);
    expect(
      result(await rpc(reopened, "client.session.recorded.summaries.page", {}))["summaries"],
    ).toMatchObject([{ submissionId: "owner-instance-b" }]);
    const search = result(
      await rpc(reopened, "client.session.recorded.messages.search", { query: "Question" }),
    );
    expect(
      (search["hits"] as ControlObject[])
        .map((hit) => hit["submissionId"] as string)
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(expected.toSorted((left, right) => left.localeCompare(right)));
    for (const principal of ["model", "plugin"] as const) {
      const denied = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths[principal],
      });
      clients.push(denied);
      expect(await rpc(denied, "client.session.usage.requests.page", { sessionId })).toMatchObject({
        kind: "response",
        error: { code: -32001 },
      });
      expect(
        await rpc(denied, "client.session.recorded.admissions.page", { sessionId }),
      ).toMatchObject({ kind: "response", error: { code: -32001 } });
    }
    expect(
      result(
        await rpc(reopened, "client.session.usage.get", {
          sessionId,
          submissionId: "foreign-request",
        }),
      ),
    ).toMatchObject({ status: "unknown", calls: [] });
    expect(
      result(
        await rpc(reopened, "client.session.recorded.messages.page", {
          sessionId,
          submissionId: "foreign-request",
        }),
      ),
    ).toMatchObject({ status: "unavailable" });
    expect(
      await rpc(reopened, "client.session.usage.get", {
        sessionId,
        submissionId: "foreign-request",
        identity: { ...identity, runtimeId: "foreign-user-runtime" },
      }),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(requests).toBe(3);
  } finally {
    for (const client of clients) await client.close();
    await application?.waitForActiveDispatches();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 15_000);
