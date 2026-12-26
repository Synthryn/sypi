import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import {
  contextWindowChoice,
  contextWindowPlan,
  validateModelControls,
  chosenTier,
  STANDARD_CONTEXT_WINDOW,
  type ModelControls,
  type RequestTuning,
  type Sampling,
} from "../../../../protocol/src/model-controls.ts";
import {
  anthropicFullWindow,
  openaiHostedSearch,
  openaiRule,
} from "../../../../protocol/src/provider-rules.ts";
import type { PrivateRuntimeProvider } from "../../service/application/types.ts";
import {
  type DeepSeekReasoningEffort,
  type CerebrasReasoningEffort,
  type GroqReasoningEffort,
  type MoonshotReasoningEffort,
  type FireworksReasoningEffort,
} from "../_dialects/chat-completions-request.ts";
import { OPENAI_COMPACT_ENDPOINT } from "../_dialects/responses.ts";
import { captureChatCompletionsOptions } from "../_dialects/chat-completions-options.ts";
import { useHostedSearch } from "./native-search.ts";
import { warmSink } from "../anthropic/cache-warmer.ts";
import { sharingUploadScope, uploadScopes } from "../anthropic/image-files.ts";
import { TRAILING_CONTEXT_MARK } from "../../context/trailing-context.ts";
import { validateChatCompletionsOptionsForModel } from "../_dialects/chat-completions-models.ts";

export function providerFamily(provider: PrivateRuntimeProvider): string {
  return provider.kind === "chat-completions"
    ? (provider.service ?? "openai")
    : (provider.kind ?? "responses");
}
export function withModelControls(
  provider: PrivateRuntimeProvider,
  raw: unknown,
): PrivateRuntimeProvider {
  const family = providerFamily(provider);
  const controls = validateModelControls(
    family,
    provider.selection.model,
    raw,
    provider.modelReasoning?.(provider.selection.model),
  );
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
/** Claude 4.6 and later think adaptively: the wire takes no budget for them. */
function adaptiveThinking(model: string): boolean {
  const match = /^claude-(?:opus|sonnet|haiku)-(\d+)-(\d{1,2})(?!\d)/.exec(model);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 4 || (major === 4 && minor >= 6);
}
function applyModelControls(
  family: string,
  model: string,
  controls: ModelControls,
  body: Record<string, unknown>,
): void {
  if (family === "messages" || family === "bedrock-converse") {
    const adaptive = adaptiveThinking(model);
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
    if (thinking && family === "messages" && thinking["type"] !== "disabled" && omitting.getStore())
      thinking = { ...thinking, display: "omitted" };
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
  } else if (family === "openrouter") {
    if (controls.effort !== undefined)
      body["reasoning"] = { ...(body["reasoning"] as object), effort: controls.effort };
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

/** Anthropic's own account, the only one given the betas and request fields gateways may refuse. */
const anthropicAccount = (provider: PrivateRuntimeProvider): boolean =>
  provider.kind === "messages" && uploadScopes.has(provider.fetcher);

/** The window the person chose for the provider's model, or why it is refused. */
export function chosenContextWindow(
  provider: PrivateRuntimeProvider,
  tuning: RequestTuning | undefined,
  supportedWindow: (model: string) => number | null | undefined,
): { readonly window?: number; readonly refused?: string } {
  const model = provider.selection.model;
  return contextWindowChoice(
    tuning?.contextWindows?.[model],
    contextWindowPlan(supportedWindow(model), anthropicAccount(provider) ? model : undefined),
  );
}

/** The line a turn shows when the chosen window is refused, so the request is not silently sent with the standard one. */
export function contextWindowNotice(
  provider: PrivateRuntimeProvider | undefined,
  tuning: RequestTuning | undefined,
  windows: {
    supportedWindow(providerId: string | undefined, model: string): number | null | undefined;
  },
): string {
  const refused =
    provider &&
    chosenContextWindow(provider, tuning, (m) => windows.supportedWindow(provider.providerId, m))
      .refused;
  return !provider || !refused
    ? ""
    : `[SyPi warning] Context window not applied for ${provider.selection.model}: ${refused}.\n`;
}

/** The tuning with one model's tier set to `tier`; a model that does not take it still ignores it. */
function tuningWithTier(
  tuning: RequestTuning | undefined,
  model: string,
  tier: string | undefined,
): RequestTuning | undefined {
  return tier === undefined
    ? tuning
    : { ...tuning, modelTiers: { ...tuning?.modelTiers, [model]: tier } };
}

/**
 * Lays the person's sampling, tier and routing choices over every request the provider sends, only
 * in the fields its dialect takes; with nothing to send the provider is returned as it is.
 */
export function withRequestTuning(
  provider: PrivateRuntimeProvider,
  sessionTuning: RequestTuning | undefined,
  /** The largest window the provider says the model supports, when it said. */
  supportedWindow: (model: string) => number | null | undefined = () => undefined,
  /** A tier this provider's requests use in place of the session's (a child's own). */
  serviceTier?: string,
): PrivateRuntimeProvider {
  const tuning = tuningWithTier(sessionTuning, provider.selection.model, serviceTier);
  const { window } = chosenContextWindow(provider, tuning, supportedWindow);
  // Anthropic's own account takes a window above the standard one only through this beta; the
  // choice is only accepted there when the model has a larger window to turn on.
  const beta =
    window !== undefined &&
    window > STANDARD_CONTEXT_WINDOW &&
    anthropicAccount(provider) &&
    !anthropicFullWindow(provider.selection.model);
  // Opus 5 takes `speed: "fast"` only with this beta; the other fast models need none.
  const fastBeta =
    anthropicAccount(provider) &&
    FAST_BETA_MODEL.test(provider.selection.model) &&
    chosenTier(tuning, "anthropic", provider.selection.model).tier === "fast";
  const edits = tuning
    ? [requestEdit(provider, tuning), cacheEdit(provider, tuning.cacheRetention)].filter(
        (edit) => edit !== undefined,
      )
    : [];
  const lead = leadsWithInstructions(provider);
  const omit = tuning?.omitThinking === true && omitsThinking(provider);
  if (edits.length === 0 && !beta && !fastBeta && !omit && !lead) return provider;
  // The thinking block is written by the model controls beneath this wrapper, so they read the flag from here.
  const send: typeof provider.fetcher = omit
    ? (input, init) => omitting.run(true, () => provider.fetcher(input, init))
    : provider.fetcher;
  return {
    ...provider,
    fetcher: sharingUploadScope(provider.fetcher, (input, init) => {
      if (typeof init?.body !== "string") return send(input, init);
      const body = parseJsonObject(init.body, "Request tuning inference request");
      for (const edit of edits) edit(body);
      // Last, so the cache route above is still made from the instructions.
      if (lead && !compacts(input)) instructionsFirst(body);
      const headers = new Headers(init.headers);
      const added = [...(beta ? [LONG_CONTEXT_BETA] : []), ...(fastBeta ? [FAST_BETA] : [])];
      if (added.length > 0)
        headers.set(
          "anthropic-beta",
          [headers.get("anthropic-beta"), ...added].filter(Boolean).join(","),
        );
      const sent = {
        ...init,
        ...(added.length > 0 ? { headers } : {}),
        body: JSON.stringify(body),
      };
      const sink = warmSink.getStore();
      if (
        sink &&
        // Warming is for Anthropic's own account only, not a marked gateway.
        (provider.cacheMarkers !== true || anthropicAccount(provider)) &&
        cacheEdit(provider, tuning?.cacheRetention) !== undefined
      )
        sink({
          fetcher: send,
          input,
          init: sent,
          ttlMs: tuning?.cacheRetention === "long" ? 3_600_000 : 300_000,
          window: window ?? STANDARD_CONTEXT_WINDOW,
        });
      return send(input, sent);
    }),
  };
}

/** Set while a request is sent for a person who hides thinking, so the controls beneath ask Anthropic to omit it. */
const omitting = new AsyncLocalStorage<true>();
/** Only Anthropic's own account is known to take `thinking.display`; the first Claude generations have no such field. */
const omitsThinking = (provider: PrivateRuntimeProvider): boolean =>
  anthropicAccount(provider) && !/^claude-(?:3|instant|2)/u.test(provider.selection.model);

const LONG_CONTEXT_BETA = "context-1m-2025-08-07";
const FAST_BETA = "fast-mode-2026-02-01";
const FAST_BETA_MODEL = /^claude-opus-5(?:-\d{8})?$/u;

/**
 * Only OpenAI's own Responses endpoints take the tier, verbosity and cache fields; a Responses-format
 * custom endpoint does not. A provider without an account id is the headless bootstrap one.
 */
const OPENAI_RESPONSES_ACCOUNTS = new Set(["openai", "openai-codex"]);
const openaiResponses = (provider: PrivateRuntimeProvider): boolean =>
  (("service" in provider.selection && provider.selection.service) || "openai") === "openai" &&
  OPENAI_RESPONSES_ACCOUNTS.has(provider.providerId ?? "openai");

/**
 * On OpenAI's API these models cache instructions only as the first `developer` message. The
 * ChatGPT plan endpoint requires the top-level field, and so does the compact endpoint.
 */
const leadsWithInstructions = (provider: PrivateRuntimeProvider): boolean =>
  (provider.kind === undefined || provider.kind === "responses") &&
  openaiResponses(provider) &&
  provider.providerId !== "openai-codex" &&
  openaiRule(provider.selection.model)?.uncachedInstructions === true;
const compacts = (input: Parameters<typeof fetch>[0]): boolean =>
  (input instanceof Request ? input.url : String(input)) === OPENAI_COMPACT_ENDPOINT;
function instructionsFirst(body: Record<string, unknown>): void {
  const { instructions, input } = body;
  if (typeof instructions !== "string" || instructions === "" || !Array.isArray(input)) return;
  delete body["instructions"];
  body["input"] = [{ role: "developer", content: instructions }, ...(input as unknown[])];
}

type BodyEdit = (body: Record<string, unknown>) => void;
const into = (key: string, fields: Record<string, unknown>): BodyEdit | undefined =>
  Object.keys(fields).length === 0
    ? undefined
    : (body) => {
        body[key] = { ...(body[key] as object), ...fields };
      };

type Block = Record<string, unknown>;
const NO_BREAKPOINT = new Set(["thinking", "redacted_thinking"]);
const MAX_BREAKPOINTS = 4;

/**
 * Asks OpenAI for the cache lifetime in the field the model takes; an unnamed model is sent
 * `in_memory`. The ChatGPT plan endpoint's body drops both fields (provider-accounts).
 */
function openaiCacheLifetime(body: Record<string, unknown>, long: boolean): void {
  const cache = openaiRule(String(body["model"]))?.cache;
  if (cache === "ttl")
    body["prompt_cache_options"] = {
      ...(body["prompt_cache_options"] as object | undefined),
      ttl: long ? "12h" : "30m",
    };
  else
    body["prompt_cache_retention"] =
      cache === "day" || (long && cache === "either") ? "24h" : "in_memory";
}

const isTail = (value: unknown): boolean =>
  typeof value === "string" && value.startsWith(TRAILING_CONTEXT_MARK);

/** Anthropic's own account, and a marked gateway's Claude models, cache the system prompt, the tool list and the newest message. */
function cacheEdit(
  provider: PrivateRuntimeProvider,
  retention: RequestTuning["cacheRetention"],
): BodyEdit | undefined {
  if (retention === undefined) return undefined;
  if (
    anthropicAccount(provider) ||
    (provider.cacheMarkers === true && /claude/iu.test(provider.selection.model))
  ) {
    const mark = { type: "ephemeral", ttl: retention === "long" ? "1h" : "5m" };
    return (body) => {
      const blocks = (value: unknown): Block[] => (Array.isArray(value) ? (value as Block[]) : []);
      const messages = blocks(body["messages"]);
      const tailOnly = (message: Block | undefined): boolean => {
        const content = message?.["content"];
        const parts = blocks(content);
        return isTail(content) || (parts.length === 1 && isTail(parts[0]?.["text"]));
      };
      // The tail differs in every request, so an entry written there is never read again: the
      // breakpoint goes on the last block before it.
      const last =
        messages.length > 1 && tailOnly(messages.at(-1)) ? messages.at(-2) : messages.at(-1);
      // A string turns into one text block, the form that can carry a breakpoint.
      if (typeof body["system"] === "string" && body["system"] !== "")
        body["system"] = [{ type: "text", text: body["system"] }];
      if (last !== undefined && typeof last["content"] === "string")
        last["content"] = [{ type: "text", text: last["content"] }];
      const sections = [blocks(body["system"]), blocks(body["tools"]), blocks(last?.["content"])];
      let room = MAX_BREAKPOINTS - JSON.stringify(body).split('"cache_control"').length + 1;
      for (const section of sections) {
        const block =
          section.length > 1 && isTail(section.at(-1)?.["text"]) ? section.at(-2) : section.at(-1);
        if (
          room > 0 &&
          block &&
          !NO_BREAKPOINT.has(String(block["type"])) &&
          !block["cache_control"]
        ) {
          block["cache_control"] = mark;
          room--;
        }
      }
    };
  }
  // Only OpenAI's own Responses service takes these fields.
  if ((provider.kind === undefined || provider.kind === "responses") && openaiResponses(provider))
    return (body) => {
      openaiCacheLifetime(body, retention === "long");
      // Requests sharing instructions share a cache route.
      if (typeof body["instructions"] === "string" && body["instructions"] !== "")
        body["prompt_cache_key"] ??= createHash("sha256")
          .update(body["instructions"])
          .digest("hex")
          .slice(0, 32);
    };
  return undefined;
}

function requestEdit(
  provider: PrivateRuntimeProvider,
  tuning: RequestTuning,
): BodyEdit | undefined {
  const { sampling = {}, openrouterVariant } = tuning;
  const model = provider.selection.model;
  if (provider.kind === "messages") {
    // Only Anthropic's own account takes the tier and top_k; gateways speaking this format may refuse them.
    const anthropic = anthropicAccount(provider);
    const fields: Record<string, unknown> = samplingFields(
      sampling,
      anthropic ? ["temperature", "topP", "topK"] : ["temperature", "topP"],
      SNAKE,
    );
    // A tier the model does not take is left out, not sent.
    const chosen = anthropic ? chosenTier(tuning, "anthropic", model).tier : undefined;
    const tier =
      chosen === undefined ? {} : chosen === "fast" ? { speed: "fast" } : { service_tier: chosen };
    if (Object.keys(fields).length + Object.keys(tier).length === 0) return undefined;
    return (body) => {
      Object.assign(body, tier);
      // The API refuses sampling while the model thinks.
      const thinking = body["thinking"] as { type?: string } | undefined;
      if (thinking === undefined || thinking.type === "disabled") Object.assign(body, fields);
    };
  }
  if (provider.kind === "generate-content") {
    const sample = into(
      "generationConfig",
      samplingFields(sampling, ["temperature", "topP", "topK"], CAMEL),
    );
    // Vertex ignores a body tier; only the Gemini API account takes it, as a top-level field.
    const tier =
      provider.providerId === "generate-content"
        ? chosenTier(tuning, "google", model).tier
        : undefined;
    if (tier === undefined) return sample;
    return (body) => {
      sample?.(body);
      body["serviceTier"] = tier;
    };
  }
  if (provider.kind === "bedrock-converse")
    return into("inferenceConfig", samplingFields(sampling, ["temperature", "topP"], CAMEL));
  if (provider.kind === "chat-completions") {
    const service = provider.service ?? "openai";
    // OpenAI's reasoning models (the catalog lists their efforts) refuse every sampling field.
    const reasoning =
      service === "openai" &&
      (provider.modelReasoning?.(provider.selection.model)?.efforts.length ?? 0) > 0;
    const fields: Record<string, unknown> = samplingFields(
      sampling,
      reasoning
        ? []
        : OPEN_WEIGHT_HOSTS.includes(service)
          ? (Object.keys(SNAKE) as SamplingKey[])
          : CHAT_KEYS,
      SNAKE,
    );
    const openaiTier = service === "openai" ? chosenTier(tuning, "openai", model).tier : undefined;
    const fireworksTier =
      service === "fireworks" ? chosenTier(tuning, "fireworks", model).tier : undefined;
    const tier = openaiTier ?? fireworksTier;
    if (tier !== undefined) fields["service_tier"] = tier;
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
  // Only OpenAI's own Responses service takes `text.verbosity` and the tier here.
  if (provider.kind !== undefined && provider.kind !== "responses") return undefined;
  const own = openaiResponses(provider);
  const verbosity = own ? sampling.textVerbosity : undefined;
  const tier = own ? chosenTier(tuning, "openai", model).tier : undefined;
  const search = own && tuning.nativeSearch === true && openaiHostedSearch(model);
  if (verbosity === undefined && tier === undefined && !search) return undefined;
  return (body) => {
    if (search) useHostedSearch(body);
    if (tier !== undefined) body["service_tier"] = tier;
    if (verbosity !== undefined) into("text", { verbosity })?.(body);
  };
}
