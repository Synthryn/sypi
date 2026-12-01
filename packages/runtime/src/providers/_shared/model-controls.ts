import { parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import {
  modelCapabilities,
  validateModelControls,
  type ModelControls,
} from "../../../../protocol/src/model-controls.ts";
import type { PrivateRuntimeProvider } from "../../service/application/types.ts";
import {
  type DeepSeekReasoningEffort,
  type CerebrasReasoningEffort,
  type GroqReasoningEffort,
  type MoonshotReasoningEffort,
  type FireworksReasoningEffort,
} from "../_dialects/chat-completions-request.ts";
import { captureChatCompletionsOptions } from "../_dialects/chat-completions-options.ts";
import { validateChatCompletionsOptionsForModel } from "../_dialects/chat-completions-models.ts";

export function providerFamily(provider: PrivateRuntimeProvider): string {
  return provider.kind === "chat-completions"
    ? (provider.service ?? "openai")
    : (provider.kind ?? "responses");
}
/** Validation occurs when resolving the admitted profile, before any transport. */
export function withModelControls(
  provider: PrivateRuntimeProvider,
  raw: unknown,
): PrivateRuntimeProvider {
  const family = providerFamily(provider);
  const controls = validateModelControls(family, provider.selection.model, raw);
  if (Object.keys(controls).length === 0) return provider;
  if (
    provider.kind === "chat-completions" &&
    ["deepseek", "cerebras", "groq", "fireworks", "moonshot"].includes(family)
  ) {
    const effort = controls.effort;
    const updated = {
      service: provider.service ?? "openai",
      ...(family === "deepseek"
        ? {
            thinking: {
              enabled:
                controls.thinking === undefined
                  ? effort !== undefined || (provider.thinking?.enabled ?? true)
                  : controls.thinking === "on",
              effort: (effort ?? provider.thinking?.effort ?? "high") as DeepSeekReasoningEffort,
            },
          }
        : {}),
      ...(family === "cerebras"
        ? {
            cerebras: {
              ...provider.cerebras,
              ...(effort === undefined
                ? {}
                : { reasoningEffort: effort as CerebrasReasoningEffort }),
            },
          }
        : {}),
      ...(family === "groq"
        ? {
            groq: {
              ...provider.groq,
              ...(effort === undefined ? {} : { reasoningEffort: effort as GroqReasoningEffort }),
            },
          }
        : {}),
      ...(family === "fireworks"
        ? {
            fireworks: {
              ...provider.fireworks,
              ...(effort === undefined
                ? {}
                : { reasoningEffort: effort as FireworksReasoningEffort }),
            },
          }
        : {}),
      ...(family === "moonshot" && provider.moonshot
        ? {
            moonshot: {
              ...provider.moonshot,
              ...(effort === undefined
                ? {}
                : { reasoningEffort: effort as MoonshotReasoningEffort }),
              ...(controls.thinking === undefined
                ? {}
                : {
                    thinking: {
                      type:
                        controls.thinking === "on" ? ("enabled" as const) : ("disabled" as const),
                      keep: controls.thinking === "on" ? ("all" as const) : null,
                    },
                  }),
            },
          }
        : {}),
    };
    const captured = captureChatCompletionsOptions(updated, provider.selection.model);
    validateChatCompletionsOptionsForModel(provider.selection.model, captured);
    return { ...provider, ...captured };
  }
  return {
    ...provider,
    fetcher: (input, init) => {
      if (typeof init?.body !== "string")
        throw new Error("Model controls require a JSON inference request");
      const body = parseJsonObject(init.body, "Model controls inference request");
      applyModelControls(family, provider.selection.model, controls, body);
      return provider.fetcher(input, { ...init, body: JSON.stringify(body) });
    },
  };
}
function applyModelControls(
  family: string,
  model: string,
  controls: ModelControls,
  body: Record<string, unknown>,
): void {
  if (family === "messages" || family === "bedrock-converse") {
    const adaptive = modelCapabilities(family, model).adaptive;
    let thinking: Record<string, unknown> | undefined;
    if (controls.thinking === "off") thinking = { type: "disabled" };
    else if (adaptive) thinking = { type: "adaptive" };
    else if (controls.thinking === "on" || controls.budget !== undefined) {
      const budget = controls.budget ?? 1024;
      const max =
        family === "messages"
          ? body["max_tokens"]
          : (body["inferenceConfig"] as Record<string, unknown> | undefined)?.["maxTokens"];
      if (typeof max !== "number" || budget >= max)
        throw new Error("Thinking budget must be smaller than max output tokens");
      thinking = { type: "enabled", budget_tokens: budget };
    }
    if (thinking) {
      if (family === "bedrock-converse")
        body["additionalModelRequestFields"] = {
          ...(body["additionalModelRequestFields"] as object),
          thinking,
        };
      else body["thinking"] = thinking;
    }
    if (controls.effort !== undefined) body["output_config"] = { effort: controls.effort };
  } else if (family === "generate-content") {
    body["generationConfig"] = {
      ...(body["generationConfig"] as object),
      thinkingConfig: { thinkingBudget: controls.thinking === "off" ? 0 : (controls.budget ?? -1) },
    };
  } else if (family === "responses" || family === "meta-responses") {
    if (controls.effort !== undefined) body["reasoning"] = { effort: controls.effort };
  } else {
    if (controls.effort !== undefined) body["reasoning_effort"] = controls.effort;
    if (controls.thinking !== undefined)
      body["thinking"] = {
        type: controls.thinking === "on" ? "enabled" : "disabled",
        ...(family === "moonshot" ? { keep: controls.thinking === "on" ? "all" : null } : {}),
      };
  }
}
