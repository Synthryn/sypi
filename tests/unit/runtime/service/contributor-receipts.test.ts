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
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import type { UsageProvider } from "../../../../packages/runtime/src/usage/reported.ts";
import { parseContributorReadback } from "../../../../packages/runtime/src/usage/contributors.ts";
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
            finishReason: toolRound || round > 2 ? "STOP" : "MAX_TOKENS",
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

const skillDocument = (text: string) =>
  `---\nname: reader\ndescription: synthetic-secret-metadata\n---\n${text}\n`;

it("trusted contributor readback identifies only included private profile instruction snapshots", async () => {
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
    const skillFile = join(workspaceDirectory, "allowed/reader/SKILL.md");
    mkdirSync(join(workspaceDirectory, "allowed/reader"), { mode: 0o700 });
    writeFileSync(skillFile, skillDocument("synthetic-secret-original-skill"));
    let requests = 0;
    let allowFreshRequests = false;
    let editingControl: PrivateLocalConnection | undefined;
    let editingProfile: string | undefined;
    const bodies: ControlObject[] = [];
    let editedProfileSave: unknown;
    const fetcher: typeof fetch = async (_url, init) => {
      if (typeof init?.body !== "string") throw new Error("missing provider body");
      bodies.push(object(JSON.parse(init.body)));
      requests++;
      if (requests > 2 && !allowFreshRequests) throw new Error("provider replayed");
      if (requests === 1) {
        writeFileSync(skillFile, skillDocument("synthetic-secret-later-skill"));
        const control = required(editingControl, "editing control"),
          profileId = required(editingProfile, "editing profile");
        await rpc(control, "client.profile.instructions.set", {
          profileId,
          text: "synthetic-secret-later-profile",
        });
        editedProfileSave = result(await rpc(control, "client.profile.save", { profileId }))[
          "result"
        ];
      }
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
        selectedSkillIds: ["reader"],
      });
      const connect = async (principal: "user" | "model" | "plugin") => {
        const runtime = required(application, "active runtime");
        const client = await connectPrivateLocalService({
          clientInstanceId: "private-user",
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
      const sessionId = object(opened["session"])["id"] as string;
      if (typeof profileId !== "string") throw new Error("missing profile");
      await confirmReadConsent(stateDirectory, workspaceDirectory, profileId);
      const projection = object(
        parseControlFrame(new TextEncoder().encode(opened["frame"] as string)).value,
      );
      const submissions = object(projection["state"])["submissions"];
      if (!Array.isArray(submissions)) throw new Error("missing submissions");
      object(object(submissions.at(-1))["execution"]);
      await rpc(user, "client.profile.instructions.set", {
        profileId,
        text: "synthetic-secret-profile",
      });
      expect(result(await rpc(user, "client.profile.save", { profileId }))["result"]).toMatchObject(
        { status: "saved" },
      );
      editingControl = control;
      editingProfile = profileId;
      const submissionId = "contributor-native-submission";
      for (const denied of [model, plugin])
        expect(
          await rpc(denied, "client.session.contributors.get", {
            sessionId,
            submissionId,
          }),
        ).toMatchObject({ kind: "response", error: { code: -32001 } });
      expect(
        await rpc(user, "client.session.contributors.get", {
          sessionId,
          submissionId,
          identity: {},
        }),
      ).toMatchObject({ kind: "response", error: { code: -32602 } });
      const peer = createRemoteProfilePeer(control);
      expect(await peer.getSessionContributors(sessionId, "missing-submission")).toMatchObject({
        status: "unknown",
        requests: [],
      });
      const terminalPromise = waitNotice(user, "runtime.session.terminal"),
        approvalPromise = waitNotice(user, "runtime.approval.pending");
      for (const notice of [terminalPromise, approvalPromise]) void notice.catch(() => undefined);
      const submitPromise = rpc(user, "client.session.submit", {
        sequenceId: submissionId,
        payload: { text: "Read then edit the permitted note." },
        selectionRevision: result(await rpc(user, "client.runtime.open", {}))["selectionRevision"],
      });
      void submitPromise.catch(() => undefined);
      const approval = await approvalPromise;
      expect(
        await rpc(control, "client.approval.decide", { approval, decision: "allow-once" }),
      ).toMatchObject({ kind: "response", result: { decision: "allow-once" } });
      expect(result(await submitPromise)).toMatchObject({ status: "admitted" });
      const terminal = await terminalPromise;
      expect(terminal["status"]).toBe(providerKind === "generate-content" ? "failed" : "completed");
      expect(requests).toBe(2);
      expect(editedProfileSave).toMatchObject({ status: "saved" });
      expect(readFileSync(join(workspaceDirectory, "allowed/note.txt"), "utf8")).toBe(replacement);
      const live = await peer.getSessionContributors(sessionId, submissionId);
      expect(live.status).toBe("available");
      expect(live.requests).toHaveLength(2);
      expect(bodies).toHaveLength(2);
      for (const request of live.requests) {
        expect(request.status).toBe("available");
        expect(request.contributors.map((entry) => entry.ordinal)).toEqual(
          request.contributors.map((_entry, index) => index),
        );
        expect(request.contributors.length).toBeGreaterThan(0);
        for (const entry of request.contributors) {
          const expectedSource = ["user-message", "assistant-message", "tool-result"].includes(
            entry.redacted.kind,
          )
            ? new RegExp(`^conversation-v1:${sessionId}:[1-9]\\d*$`, "u")
            : ["tool-definition", "tool-description"].includes(entry.redacted.kind)
              ? /^builtin-tool-v1:(?:read|edit|write|glob|search|workspace_search|command|read_skill_resource|todo|har|ask)$/u
              : entry.redacted.kind === "profile-instructions"
                ? /^profile-instructions-snapshot-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
                : entry.redacted.kind === "selected-skill"
                  ? /^selected-skill-snapshot-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
                  : /^unknown$/u;
          expect(entry.sourceId).toMatch(expectedSource);
        }
        expect(
          request.contributors.filter((entry) => entry.redacted.kind === "profile-instructions"),
        ).toHaveLength(1);
        expect(
          request.contributors.filter((entry) => entry.redacted.kind === "selected-skill"),
        ).toHaveLength(1);
      }
      const first = required(live.requests[0], "first contributors"),
        second = required(live.requests[1], "second contributors");
      expect(
        first.contributors.filter((entry) => entry.redacted.kind === "user-message"),
      ).toHaveLength(1);
      for (const kind of ["profile-instructions", "selected-skill"] as const)
        expect(first.contributors.find((entry) => entry.redacted.kind === kind)?.checksum).toBe(
          second.contributors.find((entry) => entry.redacted.kind === kind)?.checksum,
        );
      expect(
        second.contributors.find((entry) => entry.redacted.kind === "profile-instructions")
          ?.sourceId,
      ).toBe(
        first.contributors.find((entry) => entry.redacted.kind === "profile-instructions")
          ?.sourceId,
      );
      expect(
        second.contributors.find((entry) => entry.redacted.kind === "selected-skill")?.sourceId,
      ).toBe(
        first.contributors.find((entry) => entry.redacted.kind === "selected-skill")?.sourceId,
      );
      const firstUser = first.contributors.find((entry) => entry.redacted.kind === "user-message");
      expect(
        second.contributors.find((entry) => entry.redacted.kind === "user-message")?.sourceId,
      ).toBe(firstUser?.sourceId);
      const conversationIds = second.contributors
        .filter((entry) =>
          ["user-message", "assistant-message", "tool-result"].includes(entry.redacted.kind),
        )
        .map((entry) => entry.sourceId);
      expect(new Set(conversationIds).size).toBe(conversationIds.length);
      expect(first.contributors.some((entry) => entry.redacted.kind === "tool-result")).toBe(false);
      expect(
        second.contributors.filter((entry) => entry.redacted.kind === "tool-result"),
      ).toHaveLength(2);
      expect(
        second.contributors.filter((entry) => entry.redacted.kind === "assistant-message"),
      ).toHaveLength(1);
      expect(bodies.length).toBeGreaterThan(0);
      // test-lint-allow vacuous-universal: bodies.length is asserted to be positive above.
      for (const [index, body] of bodies.entries()) {
        const encoded = JSON.stringify(body);
        expect(encoded).toContain("synthetic-secret-profile");
        expect(encoded).not.toContain("profile-instructions-snapshot-v1:");
        expect(encoded).toContain("synthetic-secret-original-skill");
        expect(encoded).not.toContain("synthetic-secret-later-skill");
        expect(encoded).not.toContain("synthetic-secret-later-profile");
        const groups =
          providerKind === "bedrock-converse" ? object(body["toolConfig"])["tools"] : body["tools"];
        if (!Array.isArray(groups)) throw new Error("missing selected tool definitions");
        const definitions =
          providerKind === "generate-content"
            ? groups.flatMap((group) => object(group)["functionDeclarations"] as unknown[])
            : groups;
        const projected = required(live.requests[index], "projected contributors");
        expect(projected.contributors).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              sourceId: "builtin-tool-v1:read",
              redacted: expect.objectContaining({ kind: "tool-definition" }),
            }),
            expect.objectContaining({
              sourceId: "builtin-tool-v1:edit",
              redacted: expect.objectContaining({ kind: "tool-definition" }),
            }),
          ]),
        );
        expect(
          projected.contributors.filter((entry) => entry.redacted.kind === "tool-definition"),
        ).toHaveLength(definitions.length);
        expect(
          projected.contributors.filter((entry) => entry.redacted.kind === "tool-description"),
        ).toHaveLength(definitions.length);
        const included = definitions.map((entry) => {
          const tool = object(entry);
          const definition =
            providerKind === "chat-completions"
              ? object(tool["function"])
              : providerKind === "bedrock-converse"
                ? object(tool["toolSpec"])
                : tool;
          const name = definition["name"];
          if (typeof name !== "string") throw new Error("missing included tool name");
          return { name, description: definition["description"] };
        });
        expect(
          projected.contributors
            .filter((entry) => entry.redacted.kind === "tool-definition")
            .map((entry) => entry.sourceId),
        ).toEqual(included.map((tool) => `builtin-tool-v1:${tool.name}`));
        expect(
          projected.contributors
            .filter((entry) => entry.redacted.kind === "tool-description")
            .map((entry) => entry.sourceId),
        ).toEqual(
          included
            .filter((tool) => typeof tool.description === "string")
            .map((tool) => `builtin-tool-v1:${tool.name}`),
        );
        expect(JSON.stringify(body)).not.toContain("builtin-tool-v1:");
        expect(JSON.stringify(body)).not.toContain("selected-skill-snapshot-v1:");
        const definitionBytes = JSON.stringify(definitions);
        expect(definitionBytes).not.toContain('"name":"write"');
        expect(definitionBytes).not.toContain('"name":"command"');
        expect(definitionBytes).toContain('"name":"read"');
      }
      expect(readdirSync(join(stateDirectory, "contributor-receipts")).length).toBeGreaterThan(0);
      for (const file of readdirSync(join(stateDirectory, "contributor-receipts"))) {
        const bytes = readFileSync(join(stateDirectory, "contributor-receipts", file), "utf8");
        expect(bytes).not.toContain("synthetic-private-key");
        expect(bytes).not.toContain("discard-private-key");
        expect(bytes).not.toContain("Read then edit");
        expect(bytes).not.toContain("synthetic-secret");
        expect(bytes).not.toContain("allowed/note.txt");
      }
      const wrong = parseContributorReadback({
        ...live,
        identity: { ...live.identity, sessionId: "wrong" },
      });
      expect(wrong).toBeUndefined();
      const freshProfile = object(
        result(
          await rpc(control, "client.profile.create", {
            displayName: "Future persisted profile",
          }),
        )["result"],
      );
      const persistedId = object(freshProfile["profile"])["id"];
      if (typeof persistedId !== "string") throw new Error("missing persisted profile");
      const submitFresh = async (
        client: PrivateLocalConnection,
        id: string,
        sequenceId: string,
      ) => {
        await confirmReadConsent(stateDirectory, workspaceDirectory, id);
        // New and imported profiles carry no credential binding; choose the test provider.
        result(
          await rpc(client, "client.profile.authReferences.select", {
            profileId: id,
            credentialReference: provider.credentialReference,
            modelReference: provider.modelReference,
          }),
        );
        result(await rpc(client, "client.profile.save", { profileId: id }));
        const selected = result(await rpc(client, "client.profile.select", { profileId: id }));
        const freshSessionId = object(selected["session"])["id"] as string;
        const frame = object(
          parseControlFrame(new TextEncoder().encode(selected["frame"] as string)).value,
        );
        const accepted = object(frame["state"])["submissions"];
        if (!Array.isArray(accepted)) throw new Error("missing fresh execution");
        const label = `${providerKind}:${id}:${sequenceId}`;
        const requestsBeforeSubmit = requests;
        const freshTerminal = waitNotice(client, "runtime.session.terminal");
        void freshTerminal.catch(() => undefined);
        expect(
          result(
            await rpc(client, "client.session.submit", {
              sequenceId,
              payload: { text: "synthetic-secret-fresh-message" },
              selectionRevision: selected["selectionRevision"],
            }),
          ),
        ).toMatchObject({ status: "admitted" });
        const freshOutcome = await freshTerminal;
        expect(freshOutcome, label).toMatchObject({
          identity: { sessionId: freshSessionId, historyId: "private-history-v1" },
          submissionId: sequenceId,
          execution: { profileId: id },
          status: "completed",
        });
        expect(requests, label).toBe(requestsBeforeSubmit + 1);
        const readback = await createRemoteProfilePeer(client).getSessionContributors(
          freshSessionId,
          sequenceId,
        );
        expect(readback.identity, label).toEqual(freshOutcome["identity"]);
        expect(readback.submissionId, label).toBe(sequenceId);
        expect(readback.status, label).toBe("available");
        expect(readback.requests, label).toHaveLength(1);
        expect(readback.requests[0]?.status, label).toBe("available");
        return readback;
      };
      const generatedProfiles: ControlObject[] = [];
      const importedProfileIds: string[] = [];
      const copiedOrImportedProfileIds = new Set<string>();
      if (providerKind === "messages") {
        allowFreshRequests = true;
        const copied = object(
          result(
            await rpc(control, "client.profile.copy", {
              profileId,
              displayName: "Copied profile",
            }),
          )["result"],
        );
        const copiedId = object(copied["profile"])["id"];
        if (typeof copiedId !== "string") throw new Error("missing copied profile");
        copiedOrImportedProfileIds.add(copiedId);
        const document = result(await rpc(control, "client.profile.export", { profileId }))[
          "document"
        ];
        const imported = result(
          await rpc(control, "client.profile.import", {
            document,
            displayName: "Imported profile",
          }),
        );
        const importedId = object(imported["profile"])["id"];
        if (typeof importedId !== "string") throw new Error("missing imported profile");
        importedProfileIds.push(importedId);
        copiedOrImportedProfileIds.add(importedId);
        generatedProfiles.push(freshProfile, copied, imported);
      }
      expect(importedProfileIds).toHaveLength(providerKind === "messages" ? 1 : 0);
      expect(generatedProfiles).toHaveLength(providerKind === "messages" ? 3 : 0);
      // test-lint-allow vacuous-universal: importedProfileIds.length is asserted above and is 0 for non-messages providers.
      for (const importedId of importedProfileIds) {
        result(
          await rpc(control, "client.profile.authReferences.select", {
            profileId: importedId,
            credentialReference: base.credentialReference,
            modelReference: base.modelReference,
          }),
        );
        expect(
          result(await rpc(control, "client.profile.save", { profileId: importedId }))["result"],
        ).toMatchObject({ status: "saved" });
      }
      // test-lint-allow vacuous-universal: generatedProfiles.length is asserted above and is 0 for non-messages providers.
      for (const generated of generatedProfiles) {
        const id = object(generated["profile"])["id"];
        if (typeof id !== "string") throw new Error("missing generated profile");
        const readback = await submitFresh(control, id, `generated-${id}`);
        expect(readback.status).toBe("available");
        const users = readback.requests
          .flatMap((request) => request.contributors)
          .filter((entry) => entry.redacted.kind === "user-message");
        expect(users).toHaveLength(1);
        expect(
          users[0]?.sourceId.startsWith(`conversation-v1:${readback.identity.sessionId}:`),
        ).toBe(true);
        expect(users[0]?.sourceId).not.toBe(firstUser?.sourceId);
        expect(users[0]?.checksum).toBe(firstUser?.checksum);
        const instructions = readback.requests
          .flatMap((request) => request.contributors)
          .filter((entry) => entry.redacted.kind === "profile-instructions");
        expect(instructions).toHaveLength(copiedOrImportedProfileIds.has(id) ? 1 : 0);
        // test-lint-allow vacuous-universal: instructions.length is asserted above and is 0 for profiles without copied instructions.
        for (const instruction of instructions) {
          expect(instruction.sourceId).toMatch(
            /^profile-instructions-snapshot-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
          );
          expect(instruction.sourceId).not.toBe(
            first.contributors.find((entry) => entry.redacted.kind === "profile-instructions")
              ?.sourceId,
          );
        }
      }
      allowFreshRequests = false;
      const beforeRestart = requests;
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
      const restored = await createRemoteProfilePeer(reopened).getSessionContributors(
        sessionId,
        submissionId,
      );
      expect(restored).toEqual(live);
      expect(requests).toBe(beforeRestart);
      allowFreshRequests = true;
      const later = await submitFresh(reopened, persistedId, "after-restart");
      expect(later.status).toBe("available");
      const laterContext = later.requests
        .flatMap((request) => request.contributors)
        .filter((entry) => !["tool-definition", "tool-description"].includes(entry.redacted.kind));
      expect(laterContext).toMatchObject([
        // Only Messages submitted this profile before restart; its earlier turn remains included.
        ...(providerKind === "messages"
          ? [
              { sourceId: "unknown", redacted: { kind: "user-message", format: providerKind } },
              {
                sourceId: "unknown",
                redacted: { kind: "assistant-message", format: providerKind },
              },
            ]
          : []),
        { sourceId: "unknown", redacted: { kind: "user-message", format: providerKind } },
      ]);
      // This newly created profile has no instructions, including after restart.
      expect(
        laterContext.filter((entry) => entry.redacted.kind === "profile-instructions"),
      ).toEqual([]);
      expect(requests).toBe(beforeRestart + 1);
    } finally {
      for (const client of clients) await client.close();
      await application?.waitForActiveDispatches();
      await application?.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}, 20_000);

it("contributor sidecar failure preserves effects while live Skill revocation stops continuation", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-contributor-authority-"));
  const stateDirectory = join(temporary, "state"),
    workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed/reader"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(workspaceDirectory, "allowed/reader/SKILL.md"),
    "---\nname: reader\ndescription: bounded guidance\n---\nsynthetic-secret-guidance\n",
  );
  writeFileSync(join(workspaceDirectory, "allowed/note.txt"), initial);
  // A non-directory sidecar path deliberately makes observations unavailable.
  writeFileSync(join(stateDirectory, "contributor-receipts"), "unavailable", { mode: 0o600 });
  let requests = 0;
  let control: PrivateLocalConnection | undefined;
  const fetcher: typeof fetch = async () => {
    requests++;
    if (requests === 1) return providerResponse("responses", 2);
    if (requests !== 2) throw new Error("provider continued after revocation");
    expect(
      result(
        await rpc(required(control, "revocation control"), "client.file.grant.revoke", {
          grantId: "files",
        }),
      ),
    ).toEqual({ revoked: true });
    return providerResponse("responses", 1);
  };
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      selectedSkillIds: ["reader"],
      grants: [{ id: "files", directory: "allowed", operations: ["read", "edit"] }],
      provider: {
        kind: "responses",
        label: "Contributor control",
        credentialReference: "credential",
        modelReference: "model-reference",
        selection: { accountId: "account", apiKey: "synthetic-private-key", model: "model" },
        fetcher,
      },
    });
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          clientInstanceId: "private-user",
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const user = required(clients[0], "user");
    control = required(clients[1], "control");
    const opened = result(await rpc(user, "client.runtime.open", {})),
      profileId = object(opened["profile"])["id"],
      sessionId = object(opened["session"])["id"] as string;
    if (typeof profileId !== "string") throw new Error("missing profile");
    await confirmReadConsent(stateDirectory, workspaceDirectory, profileId);
    const peer = createRemoteProfilePeer(control);
    for (const [submissionId, expected] of [
      ["permitted", "completed"],
      ["revoked", "failed"],
    ] as const) {
      const current = result(await rpc(user, "client.runtime.open", {}));
      const projection = object(
        parseControlFrame(new TextEncoder().encode(current["frame"] as string)).value,
      );
      const submissions = object(projection["state"])["submissions"];
      if (!Array.isArray(submissions)) throw new Error("missing submissions");
      object(object(submissions.at(-1))["execution"]);
      const terminal = waitNotice(user, "runtime.session.terminal");
      void terminal.catch(() => undefined);
      expect(
        result(
          await rpc(user, "client.session.submit", {
            sequenceId: submissionId,
            payload: { text: "Read the permitted note." },
            selectionRevision: opened["selectionRevision"],
          }),
        ),
      ).toMatchObject({ status: "admitted" });
      expect((await terminal)["status"]).toBe(expected);
      const readback = await peer.getSessionContributors(sessionId, submissionId);
      expect(readback.status).toBe("unavailable");
      expect(readback.requests).toHaveLength(1);
      expect(readback.requests[0]).toMatchObject({ status: "unavailable", contributors: [] });
    }
    expect(requests).toBe(2);
    expect(readFileSync(join(workspaceDirectory, "allowed/note.txt"), "utf8")).toBe(initial);
  } finally {
    for (const client of clients) await client.close();
    await application?.waitForActiveDispatches();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 10_000);
