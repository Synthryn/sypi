import { mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { runAdmittedChatCompletionsFileLoop } from "../../../../packages/runtime/src/agent/chat-completions-file-turn-loop.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { appendAdmittedUserMessage } from "../../../../packages/runtime/src/context/request-conversation.ts";
import { withoutRequestContext } from "../../../helpers/request-context.ts";

type ProviderFamily = "responses" | "messages" | "generate-content" | "chat-completions";
type ExistingProviderFamily = Exclude<ProviderFamily, "chat-completions">;

const families: readonly ExistingProviderFamily[] = ["responses", "messages", "generate-content"];
const profileId = "profile-unsupported-history";
const identity = { runtimeId: "runtime-unsupported-history", historyId: "history-unsupported" };
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

interface CapturedRequest {
  readonly url: string;
  readonly body: ControlObject;
  readonly headers: Headers;
}

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "History Profile",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([[profileId, { status: "available", definition }]]),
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

function createRuntime(journal: OpenJournal, workspaceRoot: string): RuntimeFileExecutionOwner {
  const owner: ManagedFileOwnerPort = {
    requestEdit: async () => undefined,
    requestWrite: async () => undefined,
    isRevoked: () => false,
    isRevokedNow: () => false,
  };
  return new RuntimeFileExecutionOwner({
    workspaceRoot,
    policy: { grants: [] },
    owner,
    profiles: profiles(),
    journal,
  });
}

async function admit(
  runtime: RuntimeFileExecutionOwner,
  family: ProviderFamily,
  sessionId: string,
  submissionId: string,
  message: ControlObject,
) {
  const result = await runtime.submit({
    scope: {
      identity: { ...identity, sessionId },
      clientId: `client-${family}`,
      submissionId,
    },
    profileId,
    message,
  });
  if (result.status !== "admitted") throw new Error("private runtime did not admit the message");
  return result;
}

function scopeOf(admitted: Awaited<ReturnType<typeof admit>>) {
  return { ...admitted.admission.scope, profileId: admitted.admission.profileId };
}

function selectionFor(family: ProviderFamily) {
  return {
    accountId: `account-${family}-selected`,
    apiKey: `synthetic-key-${family}`,
    model: `model-${family}-selected`,
  };
}

function requestIdFor(family: ProviderFamily): string {
  const prefix =
    family === "responses"
      ? "__sypi_file_loop_provider_round_"
      : family === "messages"
        ? "__sypi_messages_file_loop_round_"
        : family === "generate-content"
          ? "__sypi_generate_content_file_loop_round_"
          : "__sypi_chat_completions_file_loop_round_";
  return `${prefix}1__`;
}

async function runLoop(
  family: ProviderFamily,
  admitted: Awaited<ReturnType<typeof admit>>,
  journal: OpenJournal,
  fetcher: typeof fetch,
) {
  const selection = selectionFor(family);
  if (family === "responses") {
    return runAdmittedResponsesFileLoop({
      admitted,
      selection,
      journal,
      maxModelRequests: 1,
      fetcher,
    });
  }
  if (family === "messages") {
    return runAdmittedMessagesFileLoop({
      admitted,
      selection,
      journal,
      maxModelRequests: 1,
      maxOutputTokens: 32,
      fetcher,
    });
  }
  if (family === "chat-completions") {
    return runAdmittedChatCompletionsFileLoop({
      admitted,
      selection,
      service: "mistral",
      journal,
      maxModelRequests: 1,
      fetcher,
    });
  }
  return runAdmittedGenerateContentFileLoop({
    admitted,
    selection,
    journal,
    maxModelRequests: 1,
    maxOutputTokens: 32,
    fetcher,
  });
}

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function reply(family: ProviderFamily, id: string): string {
  const text = "The selected destination received the text.";
  if (family === "responses") {
    const item = {
      id: `${id}-message`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    return [
      event("response.output_item.added", {
        response_id: id,
        output_index: 0,
        item: { id: item.id, type: "message", role: "assistant", content: [] },
      }),
      event("response.output_text.delta", {
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: item.id,
        delta: text,
      }),
      event("response.output_text.done", {
        response_id: id,
        output_index: 0,
        content_index: 0,
        item_id: item.id,
        text,
      }),
      event("response.output_item.done", { response_id: id, output_index: 0, item }),
      event("response.completed", {
        response_id: id,
        response: { id, status: "completed", output: [item] },
      }),
    ].join("");
  }
  if (family === "messages") {
    return [
      event("message_start", {
        message: {
          id,
          type: "message",
          model: "provider-reported-model",
          role: "assistant",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      }),
      event("content_block_start", { index: 0, content_block: { type: "text", text } }),
      event("content_block_stop", { index: 0 }),
      event("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      }),
      event("message_stop", {}),
    ].join("");
  }
  if (family === "chat-completions") {
    return [
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created: 1_800_000_000,
        model: "provider-reported-model",
        choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }],
      })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
  }
  return `data: ${JSON.stringify({
    candidates: [{ index: 0, content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
  })}\n\n`;
}

function responseStream(value: string): Response {
  const bytes = new TextEncoder().encode(value);
  const split = Math.ceil(bytes.length / 2);
  const chunks = [bytes.subarray(0, split), bytes.subarray(split)];
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[index++];
        if (chunk === undefined) controller.close();
        else controller.enqueue(chunk);
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );
}

function captureFetcher(family: ProviderFamily, requests: CapturedRequest[]): typeof fetch {
  let requestNumber = 0;
  return async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("provider request body was not serialized");
    const parsed: unknown = JSON.parse(init.body);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("provider request body was not an object");
    }
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url, body: parsed as ControlObject, headers: new Headers(init.headers) });
    return responseStream(reply(family, `${family}-reply-${++requestNumber}`));
  };
}

function expectedHistory(family: ProviderFamily, text: string): readonly ControlValue[] {
  if (family !== "generate-content") return [{ role: "user", content: text }];
  return [{ role: "user", parts: [{ text }] }];
}

function historyField(family: ProviderFamily): string {
  return family === "responses" ? "input" : family === "generate-content" ? "contents" : "messages";
}

function providerId(family: ProviderFamily): string {
  return family === "responses"
    ? "openai-responses"
    : family === "messages"
      ? "anthropic-messages"
      : family === "generate-content"
        ? "google-generate-content"
        : "mistral-chat-completions";
}

async function appendAssistantHistory(
  journal: OpenJournal,
  admitted: Awaited<ReturnType<typeof admit>>,
  family: ProviderFamily,
  text: string,
  opaque: ControlValue,
  sourceProviderId = providerId(family),
): Promise<void> {
  const scope = scopeOf(admitted);
  await appendAdmittedUserMessage(journal, admitted);
  await journal.conversation.appendRecord({
    ...scope,
    recordId: `${family}-assistant-history`,
    kind: "assistant-message",
    content: { text },
    provider: {
      providerId: sourceProviderId,
      accountBindingId: selectionFor(family).accountId,
      opaque,
    },
  });
  if (!(await journal.conversation.completeSubmission(scope))) {
    throw new Error("seed assistant history submission did not complete");
  }
}

function credentialHeader(family: ProviderFamily): string {
  return family === "responses" || family === "chat-completions"
    ? "authorization"
    : family === "messages"
      ? "x-api-key"
      : "x-goog-api-key";
}

it("existing provider families refuse lossy historical content", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unsupported-history-"));
  const workspaceRoot = join(temporary, "workspace");
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 });
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = createRuntime(journal, workspaceRoot);
    const mediaMessage = {
      text: "Use the attached image.",
      attachments: [{ type: "image", mediaType: "image/png", data: "AQID" }],
    } satisfies ControlObject;
    const continuation = { text: "Continue with a text-only request." } satisfies ControlObject;
    const denied: Record<ExistingProviderFamily, number> = {
      responses: 0,
      messages: 0,
      "generate-content": 0,
    };
    const unreachable: Record<ExistingProviderFamily, typeof fetch> = {
      responses: async () => {
        denied.responses++;
        throw new Error("unsupported history must not reach the provider");
      },
      messages: async () => {
        denied.messages++;
        throw new Error("unsupported history must not reach the provider");
      },
      "generate-content": async () => {
        denied["generate-content"]++;
        throw new Error("unsupported history must not reach the provider");
      },
    };

    for (const family of families) {
      const sessionId = `${family}-media-session`;
      const mediaAdmission = await admit(
        runtime,
        family,
        sessionId,
        `${family}-media`,
        mediaMessage,
      );
      expect(await runLoop(family, mediaAdmission, journal, unreachable[family])).toMatchObject({
        status: "context-unavailable",
      });

      const textAdmission = await admit(
        runtime,
        family,
        sessionId,
        `${family}-text-after-media`,
        continuation,
      );
      expect(await runLoop(family, textAdmission, journal, unreachable[family])).toMatchObject({
        status: "context-unavailable",
      });
      expect(denied[family]).toBe(0);
      const mediaCut = await journal.conversation.readRequestCut(
        scopeOf(textAdmission),
        requestIdFor(family),
      );
      expect(mediaCut?.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
        { kind: "user-message", content: mediaMessage },
        { kind: "user-message", content: continuation },
      ]);

      const assistantSessionId = `${family}-assistant-session`;
      const priorAdmission = await admit(
        runtime,
        family,
        assistantSessionId,
        `${family}-assistant-seed`,
        { text: "Earlier question." },
      );
      const priorScope = scopeOf(priorAdmission);
      await appendAdmittedUserMessage(journal, priorAdmission);
      const unsupportedAssistant = {
        text: "Earlier answer.",
        annotations: [{ type: "citation", source: "saved-provider-data" }],
      } satisfies ControlObject;
      await journal.conversation.appendRecord({
        ...priorScope,
        recordId: `${family}-unsupported-assistant`,
        kind: "assistant-message",
        content: unsupportedAssistant,
        provider: {
          providerId: providerId(family),
          accountBindingId: selectionFor(family).accountId,
        },
      });
      expect(await journal.conversation.completeSubmission(priorScope)).toBe(true);
      const laterAdmission = await admit(
        runtime,
        family,
        assistantSessionId,
        `${family}-text-after-assistant`,
        continuation,
      );
      expect(await runLoop(family, laterAdmission, journal, unreachable[family])).toMatchObject({
        status: "context-unavailable",
      });
      expect(denied[family]).toBe(0);
      const assistantCut = await journal.conversation.readRequestCut(
        scopeOf(laterAdmission),
        requestIdFor(family),
      );
      expect(assistantCut?.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
        { kind: "user-message", content: { text: "Earlier question." } },
        { kind: "assistant-message", content: unsupportedAssistant },
        { kind: "user-message", content: continuation },
      ]);

      const controlText = "Send this permitted text to the selected destination.";
      const controlAdmission = await admit(
        runtime,
        family,
        `${family}-text-control-session`,
        `${family}-text-control`,
        { text: controlText },
      );
      const requests: CapturedRequest[] = [];
      const turn = await runLoop(
        family,
        controlAdmission,
        journal,
        captureFetcher(family, requests),
      );
      expect(turn).toMatchObject({
        status: "completed",
        text: "The selected destination received the text.",
      });
      expect(requests).toHaveLength(1);
      const request = requests[0];
      if (!request) throw new Error("permitted text control did not reach the provider boundary");
      expect(withoutRequestContext(request.body[historyField(family)])).toEqual(
        expectedHistory(family, controlText),
      );
      const selection = selectionFor(family);
      const reachedSelectedModel =
        family === "generate-content"
          ? request.url.endsWith(
              `/models/${encodeURIComponent(selection.model)}:streamGenerateContent?alt=sse`,
            )
          : request.body["model"] === selection.model;
      expect(reachedSelectedModel).toBe(true);
      const expectedCredential =
        family === "responses" ? `Bearer ${selection.apiKey}` : selection.apiKey;
      expect(request.headers.get(credentialHeader(family))).toBe(expectedCredential);
      const controlCut = await journal.conversation.readRequestCut(
        scopeOf(controlAdmission),
        requestIdFor(family),
      );
      expect(controlCut).toMatchObject({
        providerId: providerId(family),
        accountBindingId: selection.accountId,
      });
    }
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("plain native assistant history crosses configured provider bindings without retagging records", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plaintext-history-"));
  const workspaceRoot = join(temporary, "workspace");
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 });
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = createRuntime(journal, workspaceRoot);
    const priorText = "Earlier question.";
    const assistantText = "Earlier answer.";
    const nextText = "Continue this conversation.";
    const successCases = [
      {
        source: "responses",
        target: "messages",
        opaque: [
          {
            id: "responses-plain-message",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: assistantText, annotations: [] }],
          },
        ],
        assistant: {
          role: "assistant",
          content: [{ type: "text", text: assistantText }],
        },
      },
      {
        source: "messages",
        target: "responses",
        opaque: [{ type: "text", text: assistantText }],
        assistant: { role: "assistant", content: assistantText },
      },
    ] as const satisfies readonly {
      readonly source: "responses" | "messages";
      readonly target: "responses" | "messages";
      readonly opaque: ControlValue;
      readonly assistant: ControlValue;
    }[];

    // test-lint-allow vacuous-universal: successCases is a fixed literal table.
    for (const [index, scenario] of successCases.entries()) {
      const sessionId = `plaintext-history-${index}`;
      const prior = await admit(runtime, scenario.source, sessionId, `${sessionId}-seed`, {
        text: priorText,
      });
      await appendAssistantHistory(journal, prior, scenario.source, assistantText, scenario.opaque);

      const next = await admit(runtime, scenario.target, sessionId, `${sessionId}-continue`, {
        text: nextText,
      });
      const requests: CapturedRequest[] = [];
      const turn = await runLoop(
        scenario.target,
        next,
        journal,
        captureFetcher(scenario.target, requests),
      );
      expect(turn).toMatchObject({ status: "completed" });
      expect(requests).toHaveLength(1);
      const request = requests[0];
      if (!request) throw new Error("plaintext continuation did not reach the destination");
      const sentHistory = request.body[historyField(scenario.target)];
      // Chat completions carry the built-in instructions as a leading system message.
      expect(
        withoutRequestContext(
          Array.isArray(sentHistory)
            ? sentHistory.filter((item) => (item as { role?: string }).role !== "system")
            : sentHistory,
        ),
      ).toEqual([
        { role: "user", content: priorText },
        scenario.assistant,
        { role: "user", content: nextText },
      ]);

      const cut = await journal.conversation.readRequestCut(
        scopeOf(next),
        requestIdFor(scenario.target),
      );
      const assistant = cut?.records.find((record) => record.kind === "assistant-message");
      expect(assistant && { content: assistant.content, provider: assistant.provider }).toEqual({
        content: { text: assistantText },
        provider: {
          providerId: providerId(scenario.source),
          accountBindingId: selectionFor(scenario.source).accountId,
          opaque: scenario.opaque,
        },
      });
    }

    const refusedCases: readonly {
      readonly source: "responses" | "messages";
      readonly target: "responses" | "messages";
      readonly text: string;
      readonly opaque: ControlValue;
    }[] = [
      {
        source: "responses",
        target: "messages",
        text: assistantText,
        opaque: [
          {
            id: "responses-tool-message",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: assistantText, annotations: [] }],
          },
          {
            id: "responses-tool-call",
            type: "function_call",
            call_id: "responses-tool-call-id",
            name: "read",
            arguments: "{}",
          },
        ],
      },
      {
        source: "messages",
        target: "responses",
        text: "Different canonical text.",
        opaque: [{ type: "text", text: assistantText }],
      },
      {
        source: "responses",
        target: "messages",
        text: assistantText,
        opaque: [
          {
            id: "responses-extended-message",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: assistantText,
                annotations: [],
                provider_extension: "unclassified output",
              },
            ],
          },
        ],
      },
    ] as const satisfies readonly {
      readonly source: "responses" | "messages";
      readonly target: "responses" | "messages";
      readonly text: string;
      readonly opaque: ControlValue;
    }[];

    // test-lint-allow vacuous-universal: refusedCases is a fixed literal table.
    for (const [index, scenario] of refusedCases.entries()) {
      const sessionId = `refused-plaintext-history-${index}`;
      const prior = await admit(runtime, scenario.source, sessionId, `${sessionId}-seed`, {
        text: priorText,
      });
      await appendAssistantHistory(journal, prior, scenario.source, scenario.text, scenario.opaque);
      const next = await admit(runtime, scenario.target, sessionId, `${sessionId}-continue`, {
        text: nextText,
      });
      let fetches = 0;
      const turn = await runLoop(scenario.target, next, journal, async () => {
        fetches++;
        throw new Error("unverified native history must not reach the provider");
      });
      expect(turn).toMatchObject({ status: "context-unavailable" });
      expect(fetches).toBe(0);
      expect((await journal.readSubmission(scopeOf(next)))?.effects).toEqual([]);
    }
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("generate-content and chat-completions text history crosses bindings, and opaque content is refused", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-native-plaintext-history-"));
  const workspaceRoot = join(temporary, "workspace");
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 });
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    const runtime = createRuntime(journal, workspaceRoot);
    const priorText = "Earlier question.";
    const assistantText = "Earlier answer.";
    const nextText = "Continue this conversation.";
    const acceptedCases = [
      {
        source: "generate-content",
        target: "chat-completions",
        opaque: { role: "model", parts: [{ text: "Earlier " }, { text: "answer." }] },
        assistant: { role: "assistant", content: assistantText },
      },
      {
        source: "chat-completions",
        target: "generate-content",
        opaque: { role: "assistant", content: assistantText },
        assistant: { role: "model", parts: [{ text: assistantText }] },
      },
      {
        source: "generate-content",
        target: "generate-content",
        opaque: {
          role: "model",
          parts: [{ text: assistantText, thoughtSignature: "same-binding-signature" }],
        },
        assistant: {
          role: "model",
          parts: [{ text: assistantText, thoughtSignature: "same-binding-signature" }],
        },
      },
    ] as const satisfies readonly {
      readonly source: ProviderFamily;
      readonly target: ProviderFamily;
      readonly opaque: ControlValue;
      readonly assistant: ControlValue;
    }[];

    // test-lint-allow vacuous-universal: acceptedCases is a fixed literal table.
    for (const [index, scenario] of acceptedCases.entries()) {
      const sessionId = `native-plaintext-history-${index}`;
      const prior = await admit(runtime, scenario.source, sessionId, `${sessionId}-seed`, {
        text: priorText,
      });
      await appendAssistantHistory(journal, prior, scenario.source, assistantText, scenario.opaque);
      const next = await admit(runtime, scenario.target, sessionId, `${sessionId}-continue`, {
        text: nextText,
      });
      const requests: CapturedRequest[] = [];
      const turn = await runLoop(
        scenario.target,
        next,
        journal,
        captureFetcher(scenario.target, requests),
      );
      expect(turn).toMatchObject({ status: "completed" });
      expect(requests).toHaveLength(1);
      const request = requests[0];
      if (!request) throw new Error("plaintext continuation did not reach the destination");
      const sentHistory = request.body[historyField(scenario.target)];
      // Chat completions carry the built-in instructions as a leading system message.
      expect(
        withoutRequestContext(
          Array.isArray(sentHistory)
            ? sentHistory.filter((item) => (item as { role?: string }).role !== "system")
            : sentHistory,
        ),
      ).toEqual([
        ...expectedHistory(scenario.target, priorText),
        scenario.assistant,
        ...expectedHistory(scenario.target, nextText),
      ]);
      const cut = await journal.conversation.readRequestCut(
        scopeOf(next),
        requestIdFor(scenario.target),
      );
      const assistant = cut?.records.find((record) => record.kind === "assistant-message");
      expect(assistant && { content: assistant.content, provider: assistant.provider }).toEqual({
        content: { text: assistantText },
        provider: {
          providerId: providerId(scenario.source),
          accountBindingId: selectionFor(scenario.source).accountId,
          opaque: scenario.opaque,
        },
      });
    }

    const refusedCases: readonly {
      readonly source: ProviderFamily;
      readonly target: ProviderFamily;
      readonly sourceProviderId?: string;
      readonly text: string;
      readonly opaque: ControlValue;
    }[] = [
      {
        source: "generate-content",
        target: "messages",
        text: assistantText,
        opaque: {
          role: "model",
          parts: [{ text: assistantText }, { functionCall: { name: "read", args: {} } }],
        },
      },
      {
        source: "generate-content",
        target: "messages",
        text: assistantText,
        opaque: { role: "model", parts: [{ text: assistantText, thought: true }] },
      },
      {
        source: "generate-content",
        target: "messages",
        text: assistantText,
        opaque: { role: "model", parts: [{ text: assistantText, thoughtSignature: "unverified" }] },
      },
      {
        source: "generate-content",
        target: "messages",
        text: assistantText,
        opaque: {
          role: "model",
          parts: [{ text: assistantText, inlineData: { mimeType: "image/png", data: "AQID" } }],
        },
      },
      {
        source: "generate-content",
        target: "messages",
        text: assistantText,
        opaque: { role: "model", parts: [{ text: assistantText }], providerExtension: "unknown" },
      },
      {
        source: "generate-content",
        target: "messages",
        text: "Different canonical text.",
        opaque: { role: "model", parts: [{ text: assistantText }] },
      },
      {
        source: "chat-completions",
        target: "generate-content",
        text: assistantText,
        opaque: { role: "assistant", content: assistantText, reasoning_content: "hidden" },
      },
      {
        source: "chat-completions",
        target: "generate-content",
        text: assistantText,
        opaque: {
          role: "assistant",
          content: assistantText,
          tool_calls: [{ id: "call-1", type: "function", function: { name: "read" } }],
        },
      },
      {
        source: "chat-completions",
        target: "generate-content",
        text: assistantText,
        opaque: { role: "assistant", content: assistantText, providerExtension: "unknown" },
      },
      {
        source: "chat-completions",
        target: "generate-content",
        sourceProviderId: "future-chat-completions",
        text: assistantText,
        opaque: { role: "assistant", content: assistantText },
      },
    ];

    // test-lint-allow vacuous-universal: refusedCases is a fixed literal table.
    for (const [index, scenario] of refusedCases.entries()) {
      const sessionId = `refused-native-plaintext-history-${index}`;
      const prior = await admit(runtime, scenario.source, sessionId, `${sessionId}-seed`, {
        text: priorText,
      });
      await appendAssistantHistory(
        journal,
        prior,
        scenario.source,
        scenario.text,
        scenario.opaque,
        scenario.sourceProviderId,
      );
      const next = await admit(runtime, scenario.target, sessionId, `${sessionId}-continue`, {
        text: nextText,
      });
      let fetches = 0;
      const turn = await runLoop(scenario.target, next, journal, async () => {
        fetches++;
        throw new Error("unverified native history must not reach the provider");
      });
      expect(turn).toMatchObject({ status: "context-unavailable" });
      expect(fetches).toBe(0);
      expect((await journal.readSubmission(scopeOf(next)))?.effects).toEqual([]);
    }
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
