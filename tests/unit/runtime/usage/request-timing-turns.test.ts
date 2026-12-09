import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { runAdmittedBedrockConverseFileLoop } from "../../../../packages/runtime/src/agent/bedrock-file-turn.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { UsageObservation } from "../../../../packages/runtime/src/usage/reported.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";

const identity = { runtimeId: "runtime-timing", historyId: "history-timing", sessionId: "s" };
const execution: ExecutionIdentity = {
  profileId: "profile-timing",
  runId: "run-timing",
  generation: "generation-timing",
  configRevision: "revision-timing",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};
const DELAY_MS = 40;

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Timing Profile",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [execution.profileId, { status: "available", definition }],
    ]),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

/** Runs `body` with one admitted submission over a scratch journal. */
async function turnOf(
  body: (
    journal: OpenJournal,
    admitted: Awaited<ReturnType<typeof startAdmitted>>,
  ) => Promise<void>,
): Promise<void> {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-timing-turn-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    const submitted = await createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client-timing", execution },
    })(
      encodeRpcRequest("client.session.submit", "timing-submit", {
        sequenceId: "timing",
        payload: { text: "Say hello." },
        selectionRevision: issueClientSelectionToken({
          identity,
          clientId: "client-timing",
          execution,
        }),
      }),
    );
    const response = submitted.response ? parseRpcEnvelope(submitted.response) : undefined;
    if (response?.kind !== "response" || "error" in response || !submitted.admitted)
      throw new Error("the submission was not admitted");
    await body(journal, await startAdmitted(journal, submitted.admitted));
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A reply whose body arrives only after `wait` ms, so the first token is later than the send. */
function slow(wait: number, bytes: Uint8Array, contentType: string): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        await sleep(wait);
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    { headers: { "content-type": contentType } },
  );
}

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/** The first attempt came back empty and was nudged, the second answered, the second answered: each is its own call with its own clock. */
function expectAttempts(seen: readonly UsageObservation[]): void {
  expect(seen).toHaveLength(2);
  const [failed, answered] = seen.map((observation) => observation.call);
  expect(failed?.startedAtMs).toBeDefined();
  expect(failed?.firstTokenAtMs).toBeUndefined();
  // The retry is timed from its own send, never from the failed attempt's.
  expect(answered?.startedAtMs).toBeGreaterThanOrEqual(failed?.finishedAtMs ?? Infinity);
  expect((answered?.startedAtMs ?? 0) - (failed?.startedAtMs ?? 0)).toBeGreaterThanOrEqual(
    DELAY_MS - 5,
  );
  const first = answered?.firstTokenAtMs;
  expect(first).toBeDefined();
  expect((first ?? 0) - (answered?.startedAtMs ?? 0)).toBeGreaterThanOrEqual(DELAY_MS - 5);
  expect(first).toBeLessThanOrEqual(answered?.finishedAtMs ?? 0);
}

it("Chat Completions times the retry that answered, from its own send", async () => {
  await turnOf(async (journal, admitted) => {
    const seen: UsageObservation[] = [];
    let sent = 0;
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted,
      selection: { accountId: "a", apiKey: "", model: "m" },
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:1234/v1/chat/completions",
        capabilities: "none",
        responseMode: "sse",
      },
      journal,
      maxModelRequests: 2,
      recordUsage: (observation) => void seen.push(observation),
      fetcher: async () => {
        sent += 1;
        const delta = sent === 1 ? { role: "assistant" } : { role: "assistant", content: "Hello" };
        const chunk = {
          id: "c",
          object: "chat.completion.chunk",
          created: 1,
          model: "m",
          choices: [{ index: 0, delta, finish_reason: "stop" }],
        };
        return slow(
          DELAY_MS,
          text(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`),
          "text/event-stream",
        );
      },
    });
    expect(turn).toMatchObject({ status: "completed", text: "Hello" });
    expectAttempts(seen);
  });
});

it("Chat Completions gives a reply that is not streamed no first token, though it answers", async () => {
  await turnOf(async (journal, admitted) => {
    const seen: UsageObservation[] = [];
    const turn = await runAdmittedChatCompletionsFileLoop({
      admitted,
      selection: { accountId: "a", apiKey: "key-openrouter", model: "m" },
      service: "openrouter",
      openrouter: { only: ["anthropic"], dataCollection: "deny", allowFallbacks: false },
      journal,
      maxModelRequests: 1,
      recordUsage: (observation) => void seen.push(observation),
      fetcher: async () => {
        const body = {
          id: "c",
          object: "chat.completion",
          created: 1,
          model: "anthropic/test",
          system_fingerprint: null,
          choices: [
            { index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
        };
        return slow(DELAY_MS, text(JSON.stringify(body)), "application/json");
      },
    });
    expect(turn).toMatchObject({ status: "completed", text: "Hello" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.call.startedAtMs).toBeDefined();
    expect(seen[0]?.call.firstTokenAtMs).toBeUndefined();
  });
});

function sseEvent(value: ControlObject): Uint8Array {
  return text(`data: ${JSON.stringify(value)}\n\n`);
}

it("Generate Content times the retry that answered, from its own send", async () => {
  await turnOf(async (journal, admitted) => {
    const seen: UsageObservation[] = [];
    let sent = 0;
    const turn = await runAdmittedGenerateContentFileLoop({
      admitted,
      selection: { accountId: "a", apiKey: "key-gemini", model: "gemini-test" },
      journal,
      maxModelRequests: 2,
      maxOutputTokens: 64,
      recordUsage: (observation) => void seen.push(observation),
      fetcher: async () => {
        sent += 1;
        return slow(
          DELAY_MS,
          sseEvent({
            candidates: [
              {
                index: 0,
                content: { role: "model", parts: sent === 1 ? [] : [{ text: "Hello" }] },
                finishReason: "STOP",
              },
            ],
          }),
          "text/event-stream",
        );
      },
    });
    expect(turn).toMatchObject({ status: "completed", text: "Hello" });
    expectAttempts(seen);
  });
});

function stringHeader(name: string, value: string): Uint8Array {
  const nameBytes = text(name);
  const valueBytes = text(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
  bytes[0] = nameBytes.length;
  bytes.set(nameBytes, 1);
  bytes[1 + nameBytes.length] = 7;
  new DataView(bytes.buffer).setUint16(2 + nameBytes.length, valueBytes.length, false);
  bytes.set(valueBytes, 4 + nameBytes.length);
  return bytes;
}

function eventFrame(type: string, value: ControlObject): Uint8Array {
  const headers = [
    stringHeader(":message-type", "event"),
    stringHeader(":event-type", type),
    stringHeader(":content-type", "application/json"),
  ];
  const headerBytes = new Uint8Array(headers.reduce((sum, header) => sum + header.length, 0));
  let at = 0;
  for (const header of headers) {
    headerBytes.set(header, at);
    at += header.length;
  }
  const payload = text(JSON.stringify(value));
  const frame = new Uint8Array(16 + headerBytes.length + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerBytes.length, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerBytes.length);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}

it("Bedrock times the retry that answered, from its own send", async () => {
  await turnOf(async (journal, admitted) => {
    const seen: UsageObservation[] = [];
    let sent = 0;
    const turn = await runAdmittedBedrockConverseFileLoop({
      admitted,
      selection: {
        accountId: "a",
        apiKey: "key-bedrock",
        model: "amazon.nova-lite-v1:0",
        region: "us-east-1",
      },
      journal,
      maxModelRequests: 2,
      maxOutputTokens: 64,
      recordUsage: (observation) => void seen.push(observation),
      fetcher: async () => {
        sent += 1;
        const frames = [
          eventFrame("messageStart", { role: "assistant" }),
          ...(sent === 1
            ? []
            : [
                eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hello" } }),
                eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
              ]),
          eventFrame("messageStop", { stopReason: "end_turn" }),
          eventFrame("metadata", { usage: { inputTokens: 8, outputTokens: 5, totalTokens: 13 } }),
        ];
        const bytes = new Uint8Array(frames.reduce((sum, frame) => sum + frame.length, 0));
        let at = 0;
        for (const frame of frames) {
          bytes.set(frame, at);
          at += frame.length;
        }
        return slow(DELAY_MS, bytes, "application/vnd.amazon.eventstream");
      },
    });
    expect(turn).toMatchObject({ status: "completed", text: "Hello" });
    expectAttempts(seen);
  });
});
