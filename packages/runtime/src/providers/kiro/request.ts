/**
 * `GenerateAssistantResponse` body from SyPi's normalized conversation. Kiro wants strictly
 * alternating user/assistant turns that open and close on a user turn; tool results ride on the
 * user turn after the assistant turn that called them.
 */
import type {
  ProviderPrepareInput,
  ToolOffer,
  TurnMessage,
} from "../../../../protocol/src/plugin-customization-contract.ts";

/** How a model takes its thinking effort, as `ListAvailableModels` advertised it. */
export interface KiroThinkingControl {
  readonly mode: "adaptive" | "effort";
  /** The model advertises an off value, so "no effort" must be sent explicitly. */
  readonly suppressWhenOff: boolean;
}

export interface KiroToolUse {
  readonly name: string;
  readonly toolUseId: string;
  readonly input: unknown;
}

interface KiroToolResult {
  readonly content: readonly { readonly text: string }[];
  readonly status: "success" | "error";
  readonly toolUseId: string;
}

interface KiroToolSpec {
  readonly toolSpecification: {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: { readonly json: unknown };
  };
}

interface KiroUserInput {
  readonly content: string;
  readonly modelId: string;
  readonly origin: "KIRO_CLI";
  readonly userInputMessageContext?: {
    readonly toolResults?: readonly KiroToolResult[];
    readonly tools?: readonly KiroToolSpec[];
  };
}

interface KiroHistoryEntry {
  readonly userInputMessage?: KiroUserInput;
  readonly assistantResponseMessage?: {
    readonly content: string;
    readonly toolUses?: readonly KiroToolUse[];
  };
}

export type KiroModelFields =
  | {
      readonly thinking: { readonly type: "adaptive"; readonly display: "summarized" };
      readonly output_config: { readonly effort: string };
      readonly max_tokens?: number;
    }
  | { readonly thinking: { readonly type: "disabled" } }
  | { readonly reasoning: { readonly effort: string } };

export interface KiroGenerateRequest {
  readonly agentMode: "vibe";
  readonly conversationState: {
    readonly chatTriggerType: "MANUAL";
    readonly agentTaskType: "vibe";
    readonly conversationId: string;
    readonly currentMessage: { readonly userInputMessage: KiroUserInput };
    readonly history?: readonly KiroHistoryEntry[];
  };
  readonly profileArn?: string;
  readonly additionalModelRequestFields?: KiroModelFields;
}

export interface KiroRequestOptions {
  readonly conversationId: string;
  /** Required for profile-bound (organisation) logins; absent for API keys and Builder ID. */
  readonly profileArn?: string | undefined;
  /** Set when the model advertised thinking controls; otherwise no thinking fields are sent. */
  readonly thinking?: KiroThinkingControl | undefined;
  /** Tools of earlier turns that are no longer offered, so history still names declared tools. */
  readonly historyTools?: readonly ToolOffer[] | undefined;
}

const CONTINUATION = "Continue.";
const TOOL_RESULT_MAX_BYTES = 800_000;
const ENCODER = new TextEncoder();

type Turn =
  | { role: "user"; text: string[]; results: KiroToolResult[] }
  | { role: "assistant"; text: string; toolUses: KiroToolUse[] };

/** Cut at the service's per-result cap on a UTF-8 boundary, saying so to the model. */
function capResult(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= TOOL_RESULT_MAX_BYTES) return text;
  const marker = "\n\n[tool output truncated]";
  const { read } = ENCODER.encodeInto(text, new Uint8Array(TOOL_RESULT_MAX_BYTES - marker.length));
  return text.slice(0, read) + marker;
}

function toTurns(
  messages: readonly TurnMessage[],
  alias: (message: Extract<TurnMessage, { kind: "tool-call" }>) => string,
): Turn[] {
  const turns: Turn[] = [];
  const user = (): Extract<Turn, { role: "user" }> => {
    const last = turns.at(-1);
    if (last?.role === "user") return last;
    const turn: Extract<Turn, { role: "user" }> = { role: "user", text: [], results: [] };
    turns.push(turn);
    return turn;
  };
  const assistant = (): Extract<Turn, { role: "assistant" }> => {
    const last = turns.at(-1);
    if (last?.role === "assistant") return last;
    user();
    const turn: Extract<Turn, { role: "assistant" }> = {
      role: "assistant",
      text: "",
      toolUses: [],
    };
    turns.push(turn);
    return turn;
  };
  for (const message of messages) {
    switch (message.kind) {
      case "system":
        break;
      case "user":
        user().text.push(wellFormed(message.text));
        break;
      case "assistant":
        if (message.text) assistant().text += wellFormed(message.text);
        break;
      case "tool-call":
        assistant().toolUses.push({
          name: alias(message),
          toolUseId: message.callId,
          input: message.arguments,
        });
        break;
      case "tool-result":
        user().results.push({
          content: [{ text: capResult(wellFormed(message.result.text)) }],
          status: message.result.status === "completed" ? "success" : "error",
          toolUseId: message.callId,
        });
        break;
    }
  }
  user();
  return turns;
}

function modelFields(
  thinking: KiroThinkingControl | undefined,
  effort: string | null,
  maxOutputTokens: number,
): KiroModelFields | undefined {
  if (!thinking) return undefined;
  if (effort === null) {
    if (!thinking.suppressWhenOff) return undefined;
    return thinking.mode === "adaptive"
      ? { thinking: { type: "disabled" } }
      : { reasoning: { effort: "none" } };
  }
  if (thinking.mode === "effort") return { reasoning: { effort } };
  // Adaptive thinking has no separate budget: max_tokens bounds the whole output.
  return {
    thinking: { type: "adaptive", display: "summarized" },
    output_config: { effort },
    ...(maxOutputTokens > 0 ? { max_tokens: Math.floor(maxOutputTokens) } : {}),
  };
}

export function buildKiroRequest(
  input: ProviderPrepareInput,
  options: KiroRequestOptions,
): KiroGenerateRequest {
  const offers = [...input.tools, ...(options.historyTools ?? [])];
  const alias = (message: Extract<TurnMessage, { kind: "tool-call" }>): string => {
    const key = JSON.stringify(message.tool);
    const offer = offers.find((tool) => JSON.stringify(tool.target) === key);
    if (!offer) throw new Error("Kiro history contains an unselected tool");
    return offer.alias;
  };
  const turns = toTurns(input.messages, alias);
  const system = wellFormed(
    input.messages
      .flatMap((message) => (message.kind === "system" ? [message.text] : []))
      .join("\n"),
  );
  const modelId = input.modelId;
  const userInput = (
    turn: Extract<Turn, { role: "user" }>,
    first: boolean,
    context?: KiroUserInput["userInputMessageContext"],
  ): KiroUserInput => {
    let content = turn.text.filter(Boolean).join("\n\n");
    if (first && system) content = content ? `${system}\n\n${content}` : system;
    if (!content && turn.results.length === 0) content = CONTINUATION;
    const fields = turn.results.length > 0 ? { ...context, toolResults: turn.results } : context;
    return {
      content,
      modelId,
      origin: "KIRO_CLI",
      ...(fields && Object.keys(fields).length > 0 ? { userInputMessageContext: fields } : {}),
    };
  };

  const current = turns.pop();
  if (current?.role !== "user") throw new Error("Kiro conversation must end on a user turn");
  const history = turns.map(
    (turn, index): KiroHistoryEntry =>
      turn.role === "assistant"
        ? {
            assistantResponseMessage: {
              content: turn.text,
              ...(turn.toolUses.length > 0 ? { toolUses: turn.toolUses } : {}),
            },
          }
        : { userInputMessage: userInput(turn, index === 0) },
  );

  const tools: KiroToolSpec[] = input.tools.map((tool) => ({
    toolSpecification: {
      name: tool.alias,
      description: tool.description,
      inputSchema: { json: tool.inputSchema },
    },
  }));
  // Kiro rejects history tool uses whose tool is not declared; retired ones get a placeholder.
  const declared = new Set(tools.map((tool) => tool.toolSpecification.name));
  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    for (const { name } of turn.toolUses) {
      if (declared.has(name)) continue;
      declared.add(name);
      tools.push({
        toolSpecification: {
          name,
          description: "Tool from earlier in this conversation; no longer available.",
          inputSchema: { json: { type: "object", properties: {} } },
        },
      });
    }
  }

  const fields = modelFields(options.thinking, input.options.effort, input.options.maxOutputTokens);
  return {
    agentMode: "vibe",
    conversationState: {
      chatTriggerType: "MANUAL",
      agentTaskType: "vibe",
      conversationId: options.conversationId,
      currentMessage: {
        userInputMessage: userInput(
          current,
          history.length === 0,
          tools.length > 0 ? { tools } : undefined,
        ),
      },
      ...(history.length > 0 ? { history } : {}),
    },
    ...(options.profileArn ? { profileArn: options.profileArn } : {}),
    ...(fields ? { additionalModelRequestFields: fields } : {}),
  };
}

/** Replaces lone surrogates, which the Kiro endpoint rejects as invalid UTF-8. */
function wellFormed(text: string): string {
  return text.replaceAll(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu,
    "\uFFFD",
  );
}
