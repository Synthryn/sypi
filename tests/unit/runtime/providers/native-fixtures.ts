// Synthetic fixtures in each wire's documented shapes, run through the real dialect and the same
// route rewrite the account transport applies. Nothing here talks to a host.
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  requestGenerateContent,
  type GenerateContentResult,
} from "../../../../packages/runtime/src/providers/_dialects/generate-content.ts";
import {
  requestMessages,
  type MessagesResult,
} from "../../../../packages/runtime/src/providers/_dialects/messages.ts";
import {
  requestResponses,
  type ResponsesResult,
  type ResponsesSelection,
} from "../../../../packages/runtime/src/providers/_dialects/responses.ts";
import {
  applyNativeRoute,
  type NativeProviderDescriptor,
  type RouteSettings,
} from "../../../../packages/runtime/src/providers/_shared/native-provider.ts";

export const KEY = "synthetic-native-key-0123";
const AZURE_HOST = "contoso.openai.azure.com";
const SETTINGS: RouteSettings = {
  account: "0123456789abcdef0123456789abcdef",
  gateway: "agents-1",
};

export interface Seen {
  url: string;
  init: RequestInit;
}

export const settingsOf = (d: NativeProviderDescriptor): RouteSettings =>
  Object.keys(d.routeSettings).length === 0 ? {} : SETTINGS;
// Azure has no default: its model is the deployment name the user types.
export const modelOf = (d: NativeProviderDescriptor): string => d.defaultModel || "deployment-1";

/** The address the descriptor documents, with the account's settings filled in. */
export function finalUrl(d: NativeProviderDescriptor): string {
  const values: Record<string, string> = {
    ...settingsOf(d),
    resourceHost: AZURE_HOST,
    model: modelOf(d),
  };
  const url = d.endpoint.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
  return d.wire === "generate-content" ? `${url}?alt=sse` : url;
}

/** Records every request; `respond` supplies the host's answer. */
export function recorder(respond: (seen: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const entry = { url, init: init ?? {} };
    seen.push(entry);
    return respond(entry);
  };
  return { seen, fetcher };
}

/** What the account transport does to the dialect's request before it leaves. */
function routed(d: NativeProviderDescriptor, base: typeof fetch): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const url = input instanceof Request ? input.url : String(input);
    const request = { url, headers, body: init?.body };
    applyNativeRoute(d, settingsOf(d), request, KEY);
    return base(request.url, { ...init, headers, body: request.body ?? null });
  };
}

const USER = "Read the note.";
const TOOL_ARGUMENTS = '{"path":"note.txt"}';
const READ = {
  name: "read",
  parameters: { type: "object", properties: { path: { type: "string" } } },
};

function serviceOf(d: NativeProviderDescriptor): "openai" | "xai" | "meta" | "azure" {
  return d.kind === "xai-responses"
    ? "xai"
    : d.kind === "meta-responses"
      ? "meta"
      : d.kind === "azure-responses"
        ? "azure"
        : "openai";
}

export function selectionFor(d: NativeProviderDescriptor): ResponsesSelection {
  const service = serviceOf(d);
  return {
    accountId: "acct",
    apiKey: KEY,
    model: modelOf(d),
    ...(service === "openai" ? {} : { service }),
    ...(service === "azure" ? { azureResourceHost: AZURE_HOST } : {}),
  };
}

export function requestBody(d: NativeProviderDescriptor): ControlObject {
  if (d.wire === "responses")
    return {
      input: [{ role: "user", content: [{ type: "input_text", text: USER }] }],
      instructions: "Be brief.",
      tools: [{ type: "function", ...READ, description: "Read a file" }],
      store: false,
    };
  if (d.wire === "messages")
    return {
      max_tokens: 128,
      messages: [{ role: "user", content: [{ type: "text", text: USER }] }],
      tools: [{ name: "read", description: "Read a file", input_schema: READ.parameters }],
      thinking: { type: "enabled", budget_tokens: 64 },
    };
  return {
    contents: [{ role: "user", parts: [{ text: USER }] }],
    tools: [{ functionDeclarations: [{ ...READ }] }],
    generationConfig: { maxOutputTokens: 128 },
  };
}

/** What any of the three native dialects answers with. */
export type NativeResult = ResponsesResult | MessagesResult | GenerateContentResult;

export async function send(
  d: NativeProviderDescriptor,
  base: typeof fetch,
  signal?: AbortSignal,
  body: ControlObject = requestBody(d),
): Promise<NativeResult> {
  const fetcher = routed(d, base);
  const common = { body, ...(signal === undefined ? {} : { signal }) };
  if (d.wire === "responses")
    return requestResponses({ selection: selectionFor(d), ...common }, fetcher);
  const selection = { accountId: "acct", apiKey: KEY, model: modelOf(d) };
  return d.wire === "messages"
    ? requestMessages({ selection, ...common }, fetcher)
    : requestGenerateContent({ selection, ...common }, fetcher);
}

const frame = (value: ControlObject, event = true): string => {
  const type = value["type"];
  return `${event && typeof type === "string" ? `event: ${type}\r\n` : ""}data: ${JSON.stringify(value)}\r\n\r\n`;
};
const stream = (text: string): Response =>
  new Response(text, { headers: { "content-type": "text/event-stream" } });

const at = (output_index: number, item: ControlObject, type: string): ControlObject => ({
  type,
  response_id: "resp-1",
  output_index,
  item,
});

function responsesAnswer(d: NativeProviderDescriptor): string {
  const meta = d.kind === "meta-responses";
  const encrypted = d.id !== "sakana";
  const reasoning = {
    id: "rs-1",
    type: "reasoning",
    summary: [{ type: "summary_text", text: "Thinking." }],
    ...(encrypted ? { encrypted_content: "opaque-reasoning" } : {}),
  };
  const message = {
    id: "msg-1",
    type: "message",
    status: "completed",
    role: "assistant",
    ...(meta ? { phase: "commentary" } : {}),
    content: [{ type: "output_text", text: "Hello world", annotations: [] }],
  };
  const call = {
    id: "fc-1",
    type: "function_call",
    call_id: "call-1",
    name: "read",
    arguments: TOOL_ARGUMENTS,
  };
  const events: ControlObject[] = [
    at(0, { ...reasoning }, "response.output_item.added"),
    at(0, reasoning, "response.output_item.done"),
    at(1, { ...message, status: "in_progress", content: [] }, "response.output_item.added"),
    {
      type: "response.output_text.delta",
      response_id: "resp-1",
      item_id: "msg-1",
      output_index: 1,
      content_index: 0,
      delta: "Hello world",
    },
    {
      type: "response.output_text.done",
      response_id: "resp-1",
      item_id: "msg-1",
      output_index: 1,
      content_index: 0,
      text: "Hello world",
    },
    at(1, message, "response.output_item.done"),
    at(2, { ...call, arguments: "" }, "response.output_item.added"),
    {
      type: "response.function_call_arguments.delta",
      response_id: "resp-1",
      item_id: "fc-1",
      output_index: 2,
      delta: '{"path":',
    },
    {
      type: "response.function_call_arguments.delta",
      response_id: "resp-1",
      item_id: "fc-1",
      output_index: 2,
      delta: '"note.txt"}',
    },
    {
      type: "response.function_call_arguments.done",
      response_id: "resp-1",
      item_id: "fc-1",
      output_index: 2,
      arguments: TOOL_ARGUMENTS,
    },
    at(2, call, "response.output_item.done"),
    {
      type: "response.completed",
      response_id: "resp-1",
      response: {
        id: "resp-1",
        status: "completed",
        output: [reasoning, message, call],
        usage: { input_tokens: 9, output_tokens: 4 },
      },
    },
  ];
  return events.map((event) => frame(event)).join("");
}

function messagesAnswer(): string {
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        id: "msg-1",
        type: "message",
        role: "assistant",
        model: "reported",
        content: [],
        usage: { input_tokens: 9, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "Thinking." },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig-1" },
    },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: "Hello world" },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "tool_use", id: "call-1", name: "read", input: {} },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: TOOL_ARGUMENTS },
    },
    { type: "content_block_stop", index: 2 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 4 },
    },
    { type: "message_stop" },
  ];
  return events.map((event) => frame(event)).join("");
}

function googleAnswer(): string {
  const parts = [
    { text: "Thinking.", thought: true },
    { text: "Hello world" },
    { functionCall: { name: "read", args: { path: "note.txt" } }, thoughtSignature: "sig-1" },
  ];
  const chunk = {
    candidates: [{ index: 0, content: { role: "model", parts }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
  };
  return frame(chunk, false);
}

/** A complete streamed answer: reasoning, `text`, one `read` tool call and usage. */
export function answer(d: NativeProviderDescriptor, text = "Hello world"): Response {
  const raw =
    d.wire === "responses"
      ? responsesAnswer(d)
      : d.wire === "messages"
        ? messagesAnswer()
        : googleAnswer();
  return stream(raw.replaceAll("Hello world", text));
}

/** The text, the one tool call and the usage a successful answer must come back as. */
export function summarize(result: NativeResult) {
  if ("candidates" in result) {
    const [candidate] = result.candidates;
    return {
      status: result.status,
      text: candidate?.text,
      calls: candidate?.functionCalls.map((call) => [call.name, call.args]),
      usage: result.usageMetadata,
    };
  }
  return {
    status: result.status,
    text: result.text,
    calls: result.toolCalls.map((call) =>
      "arguments" in call ? [call.name, JSON.parse(call.arguments)] : [call.name, call.input],
    ),
    usage: result.usage,
  };
}
