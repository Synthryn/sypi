// Provider families register here; each lives in its own `providers/<id>/` folder.
// Shared wire dialects are in `_dialects/`, provider-neutral plumbing in `_shared/`.
import type { ChatProviderDescriptor } from "./_shared/chat-provider.ts";
import type { NativeProviderDescriptor } from "./_shared/native-provider.ts";
import { aiandProvider } from "./aiand/index.ts";
import { aimlapiProvider } from "./aimlapi/index.ts";
import { anthropicApiProvider } from "./anthropic/api.ts";
import { alibabaCodingPlanCnProvider } from "./alibaba-coding-plan-cn/index.ts";
import { alibabaCodingPlanProvider } from "./alibaba-coding-plan/index.ts";
import { anthropicSubscription } from "./anthropic/subscription.ts";
import { azureResponsesProvider } from "./azure/index.ts";
import { basetenProvider } from "./baseten/index.ts";
import { cerebrasProvider } from "./cerebras/index.ts";
import { cloudflareAiGatewayProvider } from "./cloudflare-ai-gateway/index.ts";
import { coreweaveProvider } from "./coreweave/index.ts";
import { deepseekProvider } from "./deepseek/index.ts";
import { fireworksProvider } from "./fireworks/index.ts";
import { githubCopilotDevice, githubCopilotProvider } from "./github-copilot/index.ts";
import { googleGeminiProvider, googleVertexProvider } from "./google/index.ts";
import { groqProvider } from "./groq/index.ts";
import { huggingfaceProvider } from "./huggingface/index.ts";
import { kiloProvider } from "./kilo/index.ts";
import { kimiCodeDevice, kimiCodeProvider } from "./kimi-code/index.ts";
import { litellmProvider } from "./litellm/index.ts";
import { lmStudioProvider } from "./lm-studio/index.ts";
import { metaProvider } from "./meta/index.ts";
import { minimaxCodeCnProvider } from "./minimax-code-cn/index.ts";
import { minimaxCodeProvider } from "./minimax-code/index.ts";
import { minimaxAnthropicProvider } from "./minimax/anthropic.ts";
import { minimaxProvider } from "./minimax/index.ts";
import { mistralProvider } from "./mistral/index.ts";
import { moonshotProvider } from "./moonshot/index.ts";
import { nanogptProvider } from "./nanogpt/index.ts";
import { novitaProvider } from "./novita/index.ts";
import { nvidiaProvider } from "./nvidia/index.ts";
import { ollamaCloudProvider } from "./ollama-cloud/index.ts";
import { ollamaProvider } from "./ollama/index.ts";
import { opencodeGoProvider } from "./opencode-go/index.ts";
import { opencodeZenProvider } from "./opencode-zen/index.ts";
import { openaiResponsesProvider } from "./openai/responses.ts";
import { openaiSubscription } from "./openai/subscription.ts";
import { qianfanProvider } from "./qianfan/index.ts";
import { qwenPortalProvider } from "./qwen-portal/index.ts";
import { sakanaProvider } from "./sakana/index.ts";
import { siliconflowCnProvider } from "./siliconflow-cn/index.ts";
import { siliconflowProvider } from "./siliconflow/index.ts";
import { togetherProvider } from "./together/index.ts";
import { veniceProvider } from "./venice/index.ts";
import { vercelAiGatewayProvider } from "./vercel-ai-gateway/index.ts";
import { vllmProvider } from "./vllm/index.ts";
import { waferServerlessProvider } from "./wafer-serverless/index.ts";
import { xaiProvider } from "./xai/index.ts";
import { xaiResponsesProvider } from "./xai/responses.ts";
import { zaiAnthropicProvider } from "./zai/index.ts";

/** Subscription (OAuth plan) descriptors keyed by the stored credential provider id. */
export const SUBSCRIPTIONS = {
  anthropic: anthropicSubscription,
  "openai-codex": openaiSubscription,
} as const;

/** Plan providers signed in with the device code grant, keyed by the stored credential provider id. */
export const DEVICE_LOGINS = {
  "github-copilot": githubCopilotDevice,
  "kimi-code": kimiCodeDevice,
} as const;
export type DeviceLoginProvider = keyof typeof DEVICE_LOGINS;
export function isDeviceLogin(provider: string): provider is DeviceLoginProvider {
  return Object.hasOwn(DEVICE_LOGINS, provider);
}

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
  aiandProvider,
  waferServerlessProvider,
  ollamaProvider,
  ollamaCloudProvider,
  lmStudioProvider,
  vllmProvider,
  kiloProvider,
  opencodeZenProvider,
  opencodeGoProvider,
  litellmProvider,
  githubCopilotProvider,
  kimiCodeProvider,
  qwenPortalProvider,
  alibabaCodingPlanProvider,
  alibabaCodingPlanCnProvider,
];

/** Hosts served by the Responses dialect, in picker order. */
export const RESPONSES_PROVIDERS: readonly NativeProviderDescriptor[] = [
  openaiResponsesProvider,
  xaiResponsesProvider,
  azureResponsesProvider,
  metaProvider,
  sakanaProvider,
];

/** Hosts served by the Messages dialect, in picker order. */
export const MESSAGES_PROVIDERS: readonly NativeProviderDescriptor[] = [
  anthropicApiProvider,
  minimaxAnthropicProvider,
  minimaxCodeProvider,
  minimaxCodeCnProvider,
  zaiAnthropicProvider,
  vercelAiGatewayProvider,
  cloudflareAiGatewayProvider,
];

/** Hosts served by the GenerateContent dialect, in picker order. */
export const GOOGLE_PROVIDERS: readonly NativeProviderDescriptor[] = [
  googleGeminiProvider,
  googleVertexProvider,
];

export const NATIVE_PROVIDERS: readonly NativeProviderDescriptor[] = [
  ...RESPONSES_PROVIDERS,
  ...MESSAGES_PROVIDERS,
  ...GOOGLE_PROVIDERS,
];

export function nativeProvider(id: string): NativeProviderDescriptor | undefined {
  return NATIVE_PROVIDERS.find((provider) => provider.id === id);
}

export function chatProvider(id: string): ChatProviderDescriptor | undefined {
  return CHAT_PROVIDERS.find((provider) => provider.id === id);
}
