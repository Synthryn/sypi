import { anthropicMessagesApi } from "./api/anthropic-messages.lazy.ts";
import type { AnthropicOptions } from "./api/anthropic-messages.ts";
import { azureOpenAIResponsesApi } from "./api/azure-openai-responses.lazy.ts";
import type { AzureOpenAIResponsesOptions } from "./api/azure-openai-responses.ts";
import { googleGenerativeAIApi } from "./api/google-generative-ai.lazy.ts";
import type { GoogleOptions } from "./api/google-generative-ai.ts";
import { googleVertexApi } from "./api/google-vertex.lazy.ts";
import type { GoogleVertexOptions } from "./api/google-vertex.ts";
import { mistralConversationsApi } from "./api/mistral-conversations.lazy.ts";
import type { MistralOptions } from "./api/mistral-conversations.ts";
import { openAICodexResponsesApi } from "./api/openai-codex-responses.lazy.ts";
import type { OpenAICodexResponsesOptions } from "./api/openai-codex-responses.ts";
import { openAICompletionsApi } from "./api/openai-completions.lazy.ts";
import type { OpenAICompletionsOptions } from "./api/openai-completions.ts";
import { openAIResponsesApi } from "./api/openai-responses.lazy.ts";
import type { OpenAIResponsesOptions } from "./api/openai-responses.ts";
import type { SimpleStreamOptions, StreamFunction } from "./types.ts";

const anthropicMessagesStreams = anthropicMessagesApi();
const azureOpenAIResponsesStreams = azureOpenAIResponsesApi();
const googleGenerativeAIStreams = googleGenerativeAIApi();
const googleVertexStreams = googleVertexApi();
const mistralConversationsStreams = mistralConversationsApi();
const openAICodexResponsesStreams = openAICodexResponsesApi();
const openAICompletionsStreams = openAICompletionsApi();
const openAIResponsesStreams = openAIResponsesApi();

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/anthropic-messages` or `anthropicMessagesApi().stream`. */
export const streamAnthropic: StreamFunction<"anthropic-messages", AnthropicOptions> = (
  model,
  context,
  options,
) => anthropicMessagesStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/anthropic-messages` or `anthropicMessagesApi().streamSimple`. */
export const streamSimpleAnthropic: StreamFunction<"anthropic-messages", SimpleStreamOptions> = (
  model,
  context,
  options,
) => anthropicMessagesStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/azure-openai-responses` or `azureOpenAIResponsesApi().stream`. */
export const streamAzureOpenAIResponses: StreamFunction<
  "azure-openai-responses",
  AzureOpenAIResponsesOptions
> = (model, context, options) => azureOpenAIResponsesStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/azure-openai-responses` or `azureOpenAIResponsesApi().streamSimple`. */
export const streamSimpleAzureOpenAIResponses: StreamFunction<
  "azure-openai-responses",
  SimpleStreamOptions
> = (model, context, options) => azureOpenAIResponsesStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/google-generative-ai` or `googleGenerativeAIApi().stream`. */
export const streamGoogle: StreamFunction<"google-generative-ai", GoogleOptions> = (
  model,
  context,
  options,
) => googleGenerativeAIStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/google-generative-ai` or `googleGenerativeAIApi().streamSimple`. */
export const streamSimpleGoogle: StreamFunction<"google-generative-ai", SimpleStreamOptions> = (
  model,
  context,
  options,
) => googleGenerativeAIStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/google-vertex` or `googleVertexApi().stream`. */
export const streamGoogleVertex: StreamFunction<"google-vertex", GoogleVertexOptions> = (
  model,
  context,
  options,
) => googleVertexStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/google-vertex` or `googleVertexApi().streamSimple`. */
export const streamSimpleGoogleVertex: StreamFunction<"google-vertex", SimpleStreamOptions> = (
  model,
  context,
  options,
) => googleVertexStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/mistral-conversations` or `mistralConversationsApi().stream`. */
export const streamMistral: StreamFunction<"mistral-conversations", MistralOptions> = (
  model,
  context,
  options,
) => mistralConversationsStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/mistral-conversations` or `mistralConversationsApi().streamSimple`. */
export const streamSimpleMistral: StreamFunction<"mistral-conversations", SimpleStreamOptions> = (
  model,
  context,
  options,
) => mistralConversationsStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/openai-codex-responses` or `openAICodexResponsesApi().stream`. */
export const streamOpenAICodexResponses: StreamFunction<
  "openai-codex-responses",
  OpenAICodexResponsesOptions
> = (model, context, options) => openAICodexResponsesStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/openai-codex-responses` or `openAICodexResponsesApi().streamSimple`. */
export const streamSimpleOpenAICodexResponses: StreamFunction<
  "openai-codex-responses",
  SimpleStreamOptions
> = (model, context, options) => openAICodexResponsesStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/openai-completions` or `openAICompletionsApi().stream`. */
export const streamOpenAICompletions: StreamFunction<
  "openai-completions",
  OpenAICompletionsOptions
> = (model, context, options) => openAICompletionsStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/openai-completions` or `openAICompletionsApi().streamSimple`. */
export const streamSimpleOpenAICompletions: StreamFunction<
  "openai-completions",
  SimpleStreamOptions
> = (model, context, options) => openAICompletionsStreams.streamSimple(model, context, options);

/** @deprecated Use `stream` from `@synthryn/sypi-ai/api/openai-responses` or `openAIResponsesApi().stream`. */
export const streamOpenAIResponses: StreamFunction<"openai-responses", OpenAIResponsesOptions> = (
  model,
  context,
  options,
) => openAIResponsesStreams.stream(model, context, options);
/** @deprecated Use `streamSimple` from `@synthryn/sypi-ai/api/openai-responses` or `openAIResponsesApi().streamSimple`. */
export const streamSimpleOpenAIResponses: StreamFunction<
  "openai-responses",
  SimpleStreamOptions
> = (model, context, options) => openAIResponsesStreams.streamSimple(model, context, options);
