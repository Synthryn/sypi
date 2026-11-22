import type {
  ProviderPrepareInput,
  ProviderCompleteInput,
  TurnMessage,
  ToolOffer,
} from "../../../../protocol/src/plugin-customization-contract.ts";
import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import { requestResponses, type ResponsesSelection } from "./responses.ts";
import { requestMessages } from "./messages.ts";
import { requestGenerateContent } from "./generate-content.ts";
import { requestBedrockConverse } from "../amazon-bedrock/converse.ts";
import { requestChatCompletions, type ChatCompletionsRequest } from "./chat-completions.ts";
import { reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import { reportedUsage, type ClientTurnUsageCall } from "../../usage/reported.ts";
export type NormalizedOutcome = "completed" | "failed" | "cancelled" | "unknown";

export function normalizedRequestBody(
  provider: Parameters<typeof requestNormalized>[0]["provider"],
  request: ProviderPrepareInput,
  historyTools: readonly ToolOffer[] = request.tools,
): ControlObject {
  const alias = (message: Extract<TurnMessage, { kind: "tool-call" }>) => {
    const offer = historyTools.find(
      (tool) => JSON.stringify(tool.target) === JSON.stringify(message.tool),
    );
    if (!offer) throw new Error("normalized history contains an unselected tool");
    return offer.alias;
  };
  const system = request.messages
    .flatMap((message) => (message.kind === "system" ? [message.text] : []))
    .join("\n");
  if (provider === "responses")
    return {
      input: request.messages.map((message) =>
        message.kind === "tool-call"
          ? {
              type: "function_call",
              call_id: message.callId,
              name: alias(message),
              arguments: JSON.stringify(message.arguments),
            }
          : message.kind === "tool-result"
            ? {
                type: "function_call_output",
                call_id: message.callId,
                output: JSON.stringify(message.result),
              }
            : { role: message.kind, content: message.text },
      ),
      tools: request.tools.map((tool) => ({
        type: "function",
        name: tool.alias,
        description: tool.description,
        parameters: tool.inputSchema,
      })),
      max_output_tokens: request.options.maxOutputTokens,
    } as unknown as ControlObject;
  if (provider === "chat-completions")
    return {
      messages: request.messages.map((message) =>
        message.kind === "tool-call"
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: message.callId,
                  type: "function",
                  function: { name: alias(message), arguments: JSON.stringify(message.arguments) },
                },
              ],
            }
          : message.kind === "tool-result"
            ? {
                role: "tool",
                tool_call_id: message.callId,
                content: JSON.stringify(message.result),
              }
            : { role: message.kind, content: message.text },
      ),
      tools: request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.alias,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      })),
    } as unknown as ControlObject;
  if (provider === "messages")
    return {
      messages: request.messages
        .filter((message) => message.kind !== "system")
        .map((message) =>
          message.kind === "tool-call"
            ? {
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: message.callId,
                    name: alias(message),
                    input: message.arguments,
                  },
                ],
              }
            : message.kind === "tool-result"
              ? {
                  role: "user",
                  content: [
                    {
                      type: "tool_result",
                      tool_use_id: message.callId,
                      content: JSON.stringify(message.result),
                    },
                  ],
                }
              : { role: message.kind, content: message.text },
        ),
      system,
      max_tokens: request.options.maxOutputTokens,
      tools: request.tools.map((tool) => ({
        name: tool.alias,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    } as unknown as ControlObject;
  if (provider === "generate-content") {
    const callNames = new Map(
      request.messages.flatMap((message) =>
        message.kind === "tool-call" ? [[message.callId, alias(message)] as const] : [],
      ),
    );
    return {
      contents: request.messages
        .filter((message) => message.kind !== "system")
        .map((message) => ({
          role: message.kind === "assistant" || message.kind === "tool-call" ? "model" : "user",
          parts: [
            message.kind === "tool-call"
              ? {
                  functionCall: {
                    id: message.callId,
                    name: alias(message),
                    args: message.arguments,
                  },
                }
              : message.kind === "tool-result"
                ? {
                    functionResponse: {
                      id: message.callId,
                      name: callNames.get(message.callId),
                      response: message.result,
                    },
                  }
                : { text: message.text },
          ],
        })),
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      generationConfig: { maxOutputTokens: request.options.maxOutputTokens },
      tools: [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.alias,
            description: tool.description,
            parameters: tool.inputSchema,
          })),
        },
      ],
    } as unknown as ControlObject;
  }
  return {
    messages: request.messages
      .filter((message) => message.kind !== "system")
      .map((message) => ({
        role: message.kind === "assistant" || message.kind === "tool-call" ? "assistant" : "user",
        content: [
          message.kind === "tool-call"
            ? {
                toolUse: {
                  toolUseId: message.callId,
                  name: alias(message),
                  input: message.arguments,
                },
              }
            : message.kind === "tool-result"
              ? {
                  toolResult: {
                    toolUseId: message.callId,
                    content: [{ text: JSON.stringify(message.result) }],
                  },
                }
              : { text: message.text },
        ],
      })),
    ...(system ? { system: [{ text: system }] } : {}),
    inferenceConfig: { maxTokens: request.options.maxOutputTokens },
    toolConfig: {
      tools: request.tools.map((tool) => ({
        toolSpec: {
          name: tool.alias,
          description: tool.description,
          inputSchema: { json: tool.inputSchema },
        },
      })),
    },
  } as unknown as ControlObject;
}

export async function requestNormalized(input: {
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "bedrock-converse"
    | "chat-completions";
  readonly selection: ResponsesSelection & { readonly region?: string };
  readonly chat?: Omit<ChatCompletionsRequest, "selection" | "body" | "signal">;
  readonly request: ProviderPrepareInput;
  /** Retained aliases serialize prior calls without publishing revoked schemas. */
  readonly historyTools?: readonly ToolOffer[];
  /** Host-admitted legacy aliases may resolve late calls without publishing schemas. */
  readonly retainedTools?: readonly ToolOffer[];
  readonly fetcher?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly prepareBody?: (body: ControlObject) => Promise<ControlObject>;
  readonly onResponse?: (usage: ClientTurnUsageCall, outcome: NormalizedOutcome) => Promise<void>;
}): Promise<ProviderCompleteInput> {
  const { request, selection, signal } = input;
  const prepare = input.prepareBody ?? (async (body: ControlObject) => body);
  const tools = new Map(request.tools.map((tool) => [tool.alias, tool]));
  for (const tool of input.retainedTools ?? [])
    if (!tools.has(tool.alias)) tools.set(tool.alias, tool);
  const body = normalizedRequestBody(input.provider, request, input.historyTools);
  const common = {
    selection: { ...selection, model: request.modelId },
    ...(signal ? { signal } : {}),
  };
  let text = "";
  let calls: readonly { id: string; name: string; args: unknown }[] = [];
  if (input.provider === "responses") {
    const response = await requestResponses(
      {
        ...common,
        body: await prepare(body),
      },
      input.fetcher,
    );
    await input.onResponse?.(
      reportedUsage(input.provider, 1, response),
      response.status === "completed"
        ? "completed"
        : response.status === "cancelled"
          ? "cancelled"
          : response.status === "unknown"
            ? "unknown"
            : "failed",
    );
    if (response.status !== "completed") throw new Error(`model request ${response.status}`);
    text = response.text;
    calls = response.toolCalls.map((call) => ({
      id: call.callId,
      name: call.name,
      args: JSON.parse(call.arguments),
    }));
  } else if (input.provider === "chat-completions") {
    const response = await requestChatCompletions(
      {
        ...common,
        ...input.chat,
        body: await prepare(body),
      },
      input.fetcher,
    );
    await input.onResponse?.(
      reportedUsage(input.provider, 1, response),
      response.status === "completed"
        ? "completed"
        : response.status === "cancelled"
          ? "cancelled"
          : response.status === "unknown"
            ? "unknown"
            : "failed",
    );
    if (response.status !== "completed") throw new Error(`model request ${response.status}`);
    text = response.text;
    calls = response.toolCalls.map((call) => ({
      id: call.callId,
      name: call.name,
      args: JSON.parse(call.arguments),
    }));
  } else if (input.provider === "messages") {
    const response = await requestMessages(
      {
        ...common,
        body: await prepare(body),
      },
      input.fetcher,
    );
    await input.onResponse?.(
      reportedUsage(input.provider, 1, response),
      response.status === "completed"
        ? "completed"
        : response.status === "cancelled"
          ? "cancelled"
          : response.status === "unknown"
            ? "unknown"
            : "failed",
    );
    if (response.status !== "completed") throw new Error(`model request ${response.status}`);
    text = response.text;
    calls = response.toolCalls.map((call) => ({ id: call.id, name: call.name, args: call.input }));
  } else if (input.provider === "generate-content") {
    const response = await requestGenerateContent(
      {
        ...common,
        body: await prepare(body),
      },
      input.fetcher,
    );
    await input.onResponse?.(
      reportedUsage(input.provider, 1, response),
      response.status === "completed"
        ? "completed"
        : response.status === "cancelled"
          ? "cancelled"
          : response.status === "unknown"
            ? "unknown"
            : "failed",
    );
    if (response.status !== "completed" || !response.candidates[0])
      throw new Error(`model request ${response.status}`);
    text = response.candidates[0].text;
    calls = response.candidates[0].functionCalls.map((call, index) => ({
      id: call.id ?? `${request.requestId}:${index}`,
      name: call.name,
      args: call.args ?? {},
    }));
  } else {
    if (!selection.region) throw new Error("Bedrock region is unavailable");
    const response = await requestBedrockConverse(
      {
        ...common,
        selection: { ...common.selection, region: selection.region },
        body: await prepare(body),
      },
      input.fetcher,
    );
    await input.onResponse?.(
      reportedUsage(input.provider, 1, response),
      response.status === "completed"
        ? "completed"
        : response.status === "cancelled"
          ? "cancelled"
          : response.status === "unknown"
            ? "unknown"
            : "failed",
    );
    if (response.status !== "completed") throw new Error(`model request ${response.status}`);
    text = response.text;
    calls = response.toolCalls.map((call) => ({ id: call.id, name: call.name, args: call.input }));
  }
  const output: TurnMessage[] = text ? [{ kind: "assistant", text }] : [];
  for (const call of calls) {
    const tool: ToolOffer | undefined = tools.get(call.name);
    if (!tool) throw new Error("model returned an unselected tool");
    output.push({
      kind: "tool-call",
      callId: call.id,
      tool: tool.target,
      arguments: call.args as Extract<TurnMessage, { kind: "tool-call" }>["arguments"],
    });
  }
  if (
    selection.apiKey !== "" &&
    reflectsSelectedCredential(JSON.stringify(output), selection.apiKey)
  )
    throw new Error("credential reflected in normalized output");
  return { requestId: request.requestId, output, finish: calls.length ? "tool-calls" : "complete" };
}

/** Summary requests use the same host-owned transport and never enter plugin callbacks. */
export async function summarizeNormalized(
  input: Pick<
    Parameters<typeof requestNormalized>[0],
    "provider" | "selection" | "chat" | "fetcher" | "signal"
  >,
  body: ControlObject,
) {
  const common = {
    selection: input.selection,
    body,
    ...(input.signal ? { signal: input.signal } : {}),
  };
  const response =
    input.provider === "responses"
      ? await requestResponses(common, input.fetcher)
      : input.provider === "messages"
        ? await requestMessages(common, input.fetcher)
        : input.provider === "chat-completions"
          ? await requestChatCompletions({ ...common, ...input.chat }, input.fetcher)
          : input.provider === "generate-content"
            ? await requestGenerateContent(common, input.fetcher)
            : await requestBedrockConverse(
                {
                  ...common,
                  selection: { ...input.selection, region: input.selection.region ?? "" },
                },
                input.fetcher,
              );
  return {
    text:
      "text" in response
        ? response.text
        : "candidates" in response
          ? (response.candidates[0]?.text ?? "")
          : "",
    completed: response.status === "completed",
    outcome: (response.status === "completed"
      ? "completed"
      : response.status === "cancelled"
        ? "cancelled"
        : response.status === "unknown"
          ? "unknown"
          : "failed") as NormalizedOutcome,
    usage: reportedUsage(input.provider, 1, response),
  };
}
