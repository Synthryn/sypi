import { parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import {
  modelCapabilities,
  validateModelControls,
  type ModelControls,
  type RequestTuning,
  type Sampling,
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
import { sharingUploadScope, uploadScopes } from "../anthropic/image-files.ts";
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
    fetcher: sharingUploadScope(provider.fetcher, (input, init) => {
      // Only inference requests are JSON text; an image upload passes through as it is.
      if (typeof init?.body !== "string") return provider.fetcher(input, init);
      const body = parseJsonObject(init.body, "Model controls inference request");
      applyModelControls(family, provider.selection.model, controls, body);
      return provider.fetcher(input, { ...init, body: JSON.stringify(body) });
    }),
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

type SamplingKey = Exclude<keyof Sampling, "textVerbosity">;
const SNAKE: Record<SamplingKey, string> = {
  temperature: "temperature",
  topP: "top_p",
  topK: "top_k",
  minP: "min_p",
  presencePenalty: "presence_penalty",
  repetitionPenalty: "repetition_penalty",
};
const CAMEL: Partial<Record<SamplingKey, string>> = {
  temperature: "temperature",
  topP: "topP",
  topK: "topK",
};
/** What every OpenAI-compatible host takes; the open-weight hosts below also take the rest. */
const CHAT_KEYS: readonly SamplingKey[] = ["temperature", "topP", "presencePenalty"];
const OPEN_WEIGHT_HOSTS = ["fireworks", "openrouter"];

/** The sampling a dialect accepts, as the wire's own field names; anything else is not sent. */
function samplingFields(
  sampling: Sampling,
  keys: readonly SamplingKey[],
  names: Partial<Record<SamplingKey, string>>,
): Record<string, number> {
  const fields: Record<string, number> = {};
  for (const key of keys) {
    const value = sampling[key];
    const name = names[key];
    if (value !== undefined && name !== undefined) fields[name] = value;
  }
  return fields;
}

/**
 * Lays the person's sampling, tier and routing choices over every request the provider sends, only
 * in the fields its dialect takes; with nothing to send the provider is returned as it is.
 */
export function withRequestTuning(
  provider: PrivateRuntimeProvider,
  tuning: RequestTuning | undefined,
): PrivateRuntimeProvider {
  const edit = tuning && requestEdit(provider, tuning);
  if (edit === undefined) return provider;
  return {
    ...provider,
    fetcher: sharingUploadScope(provider.fetcher, (input, init) => {
      if (typeof init?.body !== "string") return provider.fetcher(input, init);
      const body = parseJsonObject(init.body, "Request tuning inference request");
      edit(body);
      return provider.fetcher(input, { ...init, body: JSON.stringify(body) });
    }),
  };
}

type BodyEdit = (body: Record<string, unknown>) => void;
const into = (key: string, fields: Record<string, unknown>): BodyEdit | undefined =>
  Object.keys(fields).length === 0
    ? undefined
    : (body) => {
        body[key] = { ...(body[key] as object), ...fields };
      };

function requestEdit(
  provider: PrivateRuntimeProvider,
  tuning: RequestTuning,
): BodyEdit | undefined {
  const { sampling = {}, openrouterVariant, openaiTier, anthropicTier } = tuning;
  if (provider.kind === "messages") {
    // Only Anthropic's own account takes the tier and top_k; gateways speaking this format may refuse them.
    const anthropic = uploadScopes.has(provider.fetcher);
    const fields: Record<string, unknown> = samplingFields(
      sampling,
      anthropic ? ["temperature", "topP", "topK"] : ["temperature", "topP"],
      SNAKE,
    );
    const tier = anthropicTier === undefined || !anthropic ? {} : { service_tier: anthropicTier };
    if (Object.keys(fields).length + Object.keys(tier).length === 0) return undefined;
    return (body) => {
      Object.assign(body, tier);
      // The API refuses sampling while the model thinks.
      const thinking = body["thinking"] as { type?: string } | undefined;
      if (thinking === undefined || thinking.type === "disabled") Object.assign(body, fields);
    };
  }
  if (provider.kind === "generate-content")
    return into(
      "generationConfig",
      samplingFields(sampling, ["temperature", "topP", "topK"], CAMEL),
    );
  if (provider.kind === "bedrock-converse")
    return into("inferenceConfig", samplingFields(sampling, ["temperature", "topP"], CAMEL));
  if (provider.kind === "chat-completions") {
    const service = provider.service ?? "openai";
    // OpenAI's reasoning models (the catalog lists their efforts) refuse every sampling field.
    const reasoning =
      service === "openai" &&
      modelCapabilities(service, provider.selection.model).efforts !== undefined;
    const fields: Record<string, unknown> = samplingFields(
      sampling,
      reasoning
        ? []
        : OPEN_WEIGHT_HOSTS.includes(service)
          ? (Object.keys(SNAKE) as SamplingKey[])
          : CHAT_KEYS,
      SNAKE,
    );
    if (service === "openai" && openaiTier !== undefined) fields["service_tier"] = openaiTier;
    const variant = service === "openrouter" ? openrouterVariant : undefined;
    if (Object.keys(fields).length === 0 && variant === undefined) return undefined;
    return (body) => {
      Object.assign(body, fields);
      // A model id that already names a variant keeps it.
      if (
        variant !== undefined &&
        typeof body["model"] === "string" &&
        !body["model"].includes(":")
      )
        body["model"] = `${body["model"]}:${variant}`;
    };
  }
  const verbosity = sampling.textVerbosity;
  // Only OpenAI's own Responses service takes `text.verbosity` here.
  return provider.kind === undefined || provider.kind === "responses"
    ? verbosity === undefined
      ? undefined
      : into("text", { verbosity })
    : undefined;
}
