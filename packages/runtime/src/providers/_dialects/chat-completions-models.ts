import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import type {
  CapturedChatCompletionsOptions,
  CerebrasChatCompletionsSettings,
  GroqChatCompletionsSettings,
  MoonshotChatCompletionsSettings,
} from "./chat-completions-request.ts";
import { isObject, text, validateVeniceModel } from "./chat-completions-options.ts";

export function cerebrasDefaultReasoning(model: string): boolean | undefined {
  switch (model) {
    case "qwen-3.8-27b":
    case "gpt-oss-120b":
    case "kimi-k2.7-code":
      return true;
    case "gemma-4-31b":
      return false;
    default:
      return undefined;
  }
}

export function cerebrasRequestSettings(
  model: string,
  settings: CerebrasChatCompletionsSettings,
): ControlObject {
  const knownModel = cerebrasDefaultReasoning(model) !== undefined;
  const effort = settings.reasoningEffort;
  if (effort !== undefined) {
    if (!knownModel) {
      throw new TypeError("Cerebras reasoning effort is unsupported for this undocumented model");
    }
    if (model === "gpt-oss-120b" && effort === "none") {
      throw new TypeError("Cerebras gpt-oss-120b does not support disabling reasoning");
    }
    if (model === "kimi-k2.7-code") {
      throw new TypeError("Cerebras kimi-k2.7-code ignores reasoning effort");
    }
  }
  if (settings.clearThinking !== undefined && model !== "qwen-3.8-27b") {
    throw new TypeError("Cerebras clear thinking is supported only by qwen-3.8-27b");
  }
  return {
    ...(knownModel ? { reasoning_format: "parsed" } : {}),
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
    ...(settings.clearThinking === undefined ? {} : { clear_thinking: settings.clearThinking }),
  };
}

function cerebrasQwenStrictSchema(value: ControlValue): ControlValue {
  if (!isObject(value)) return value;
  const projected: Record<string, ControlValue | undefined> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "pattern" || key === "minLength" || key === "maxLength") continue;
    if (key === "properties" && isObject(child)) {
      const properties: Record<string, ControlValue | undefined> = {};
      for (const [name, schema] of Object.entries(child)) {
        properties[name] = schema === undefined ? undefined : cerebrasQwenStrictSchema(schema);
      }
      projected[key] = properties;
    } else if (key === "items" && isObject(child)) {
      projected[key] = cerebrasQwenStrictSchema(child);
    } else if (key === "items" && Array.isArray(child)) {
      projected[key] = child.map(cerebrasQwenStrictSchema);
    } else if (key === "additionalProperties" && isObject(child)) {
      projected[key] = cerebrasQwenStrictSchema(child);
    } else {
      projected[key] = child;
    }
  }
  return projected;
}

export function cerebrasQwenStrictTools(tools: readonly ControlValue[]): ControlValue[] {
  return tools.map((tool) => {
    if (!isObject(tool) || !isObject(tool["function"])) return tool;
    const fn = tool["function"];
    const parameters = fn["parameters"];
    if (!isObject(parameters)) return tool;
    return {
      ...tool,
      function: { ...fn, parameters: cerebrasQwenStrictSchema(parameters) },
    };
  });
}

const MOONSHOT_K2_MODELS = new Set(["kimi-k2.6", "kimi-k2.7-code", "kimi-k2.7-code-highspeed"]);

export function moonshotThinkingEnabled(
  model: string,
  settings: MoonshotChatCompletionsSettings,
): boolean {
  return model !== "kimi-k2.6" || settings.thinking?.type === "enabled";
}

export function moonshotReasoningRequired(
  model: string,
  settings: MoonshotChatCompletionsSettings,
): boolean {
  return (
    model === "kimi-k2.7-code" ||
    model === "kimi-k2.7-code-highspeed" ||
    (model === "kimi-k2.6" && settings.thinking?.type === "enabled")
  );
}

function validateMoonshotSettingsForModel(
  model: string,
  settings: MoonshotChatCompletionsSettings,
): void {
  const maxCompletionTokens =
    model === "kimi-k3" ? 1_048_576 : MOONSHOT_K2_MODELS.has(model) ? 256_000 : undefined;
  if (maxCompletionTokens === undefined) {
    throw new TypeError("Moonshot model is unsupported by the documented API contract");
  }
  if (settings.maxCompletionTokens > maxCompletionTokens) {
    throw new TypeError("Moonshot maxCompletionTokens exceeds the selected model context limit");
  }
  if (model === "kimi-k3") {
    if (settings.reasoningEffort === undefined || settings.thinking !== undefined) {
      throw new TypeError("Moonshot kimi-k3 requires reasoningEffort and does not accept thinking");
    }
    return;
  }
  if (settings.reasoningEffort !== undefined || settings.thinking === undefined) {
    throw new TypeError(
      "Moonshot K2 models require explicit thinking settings, not reasoningEffort",
    );
  }
  if (model === "kimi-k2.6" && settings.thinking.type === "disabled") {
    if (settings.thinking.keep !== null) {
      throw new TypeError("Moonshot kimi-k2.6 disabled thinking cannot preserve reasoning history");
    }
    return;
  }
  if (
    model !== "kimi-k2.6" &&
    (settings.thinking.type !== "enabled" || settings.thinking.keep !== "all")
  ) {
    throw new TypeError("Moonshot kimi-k2.7-code requires enabled, preserved thinking");
  }
}

export function validateChatCompletionsOptionsForModel(
  model: string,
  options: CapturedChatCompletionsOptions,
): void {
  if (options.service === "openrouter") {
    const selectedModel = text(model, "model");
    if (selectedModel.startsWith("openrouter/")) {
      throw new TypeError("OpenRouter router model aliases are unsupported");
    }
    if (selectedModel.endsWith(":online")) {
      throw new TypeError("OpenRouter online model variants are unsupported");
    }
  }
  if (options.service === "cerebras") {
    cerebrasRequestSettings(text(model, "model"), options.cerebras);
  }
  if (options.service === "groq") groqRequestSettings(text(model, "model"), options.groq);
  if (options.service === "venice") validateVeniceModel(text(model, "model"));
  if (options.service === "moonshot") {
    validateMoonshotSettingsForModel(text(model, "model"), options.moonshot);
  }
}

export function groqRequestSettings(
  model: string,
  settings: GroqChatCompletionsSettings,
): ControlObject {
  const effort = settings.reasoningEffort;
  if (model === "qwen/qwen3.8-27b") {
    if (settings.includeReasoning !== undefined) {
      throw new TypeError("Groq includeReasoning is supported only by GPT-OSS models");
    }
    if (
      settings.reasoningFormat !== undefined &&
      settings.reasoningFormat !== "parsed" &&
      settings.reasoningFormat !== "hidden"
    ) {
      throw new TypeError("Groq reasoning format must be parsed or hidden");
    }
    return {
      reasoning_format:
        settings.reasoningFormat === undefined ? "parsed" : settings.reasoningFormat,
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    };
  }
  if (model === "openai/gpt-oss-20b" || model === "openai/gpt-oss-120b") {
    if (settings.reasoningFormat !== undefined) {
      throw new TypeError("Groq reasoningFormat is supported only by qwen/qwen3.8-27b");
    }
    if (effort === "none" || effort === "default") {
      throw new TypeError("Groq GPT-OSS reasoning effort must be low, medium, or high");
    }
    return {
      ...(settings.includeReasoning === undefined
        ? {}
        : { include_reasoning: settings.includeReasoning }),
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    };
  }
  throw new TypeError("Groq model is unsupported by the documented reasoning contract");
}
