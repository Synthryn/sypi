// Provider families register here; each lives in its own `providers/<id>/` folder.
// Shared wire dialects are in `_dialects/`, provider-neutral plumbing in `_shared/`.
import type { ChatProviderDescriptor } from "./_shared/chat-provider.ts";
import { aiandProvider } from "./aiand/index.ts";
import { aimlapiProvider } from "./aimlapi/index.ts";
import { anthropicSubscription } from "./anthropic/subscription.ts";
import { basetenProvider } from "./baseten/index.ts";
import { cerebrasProvider } from "./cerebras/index.ts";
import { coreweaveProvider } from "./coreweave/index.ts";
import { deepseekProvider } from "./deepseek/index.ts";
import { fireworksProvider } from "./fireworks/index.ts";
import { groqProvider } from "./groq/index.ts";
import { huggingfaceProvider } from "./huggingface/index.ts";
import { lmStudioProvider } from "./lm-studio/index.ts";
import { metaProvider } from "./meta/index.ts";
import { minimaxProvider } from "./minimax/index.ts";
import { mistralProvider } from "./mistral/index.ts";
import { moonshotProvider } from "./moonshot/index.ts";
import { nanogptProvider } from "./nanogpt/index.ts";
import { novitaProvider } from "./novita/index.ts";
import { nvidiaProvider } from "./nvidia/index.ts";
import { ollamaCloudProvider } from "./ollama-cloud/index.ts";
import { ollamaProvider } from "./ollama/index.ts";
import { openaiSubscription } from "./openai/subscription.ts";
import { qianfanProvider } from "./qianfan/index.ts";
import { sakanaProvider } from "./sakana/index.ts";
import { siliconflowCnProvider } from "./siliconflow-cn/index.ts";
import { siliconflowProvider } from "./siliconflow/index.ts";
import { togetherProvider } from "./together/index.ts";
import { veniceProvider } from "./venice/index.ts";
import { vllmProvider } from "./vllm/index.ts";
import { waferServerlessProvider } from "./wafer-serverless/index.ts";
import { xaiProvider } from "./xai/index.ts";

/** Subscription (OAuth plan) descriptors keyed by the stored credential provider id. */
export const SUBSCRIPTIONS = {
  anthropic: anthropicSubscription,
  "openai-codex": openaiSubscription,
} as const;

/** API-key and local providers of the OpenAI-style family, in picker order. */
export const CHAT_PROVIDERS: readonly ChatProviderDescriptor[] = [
  xaiProvider,
  deepseekProvider,
  groqProvider,
  cerebrasProvider,
  fireworksProvider,
  togetherProvider,
  mistralProvider,
  nvidiaProvider,
  novitaProvider,
  moonshotProvider,
  siliconflowProvider,
  siliconflowCnProvider,
  veniceProvider,
  basetenProvider,
  huggingfaceProvider,
  minimaxProvider,
  qianfanProvider,
  aimlapiProvider,
  nanogptProvider,
  coreweaveProvider,
  metaProvider,
  sakanaProvider,
  aiandProvider,
  waferServerlessProvider,
  ollamaProvider,
  ollamaCloudProvider,
  lmStudioProvider,
  vllmProvider,
];

export function chatProvider(id: string): ChatProviderDescriptor | undefined {
  return CHAT_PROVIDERS.find((provider) => provider.id === id);
}
