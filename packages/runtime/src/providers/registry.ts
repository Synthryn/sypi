// Provider families register here; each lives in its own `providers/<id>/` folder.
// Shared wire dialects are in `_dialects/`, provider-neutral plumbing in `_shared/`.
import type { BrowserLogin } from "./_shared/browser-login.ts";
import type { ChatProviderDescriptor } from "./_shared/chat-provider.ts";
import type { CredentialBinding } from "./_shared/credentials.ts";
import type { DeviceFlow } from "./_shared/device-flow.ts";
import type { HostTransport } from "./_shared/host-transport.ts";
import type { NativeProviderDescriptor } from "./_shared/native-provider.ts";
import { chutesProvider } from "./chutes/index.ts";
import { inceptionProvider } from "./inception/index.ts";
import { zenmuxProvider } from "./zenmux/index.ts";
import { xiaomiProvider } from "./xiaomi/index.ts";
import { alibabaTokenPlanProvider } from "./alibaba-token-plan/index.ts";
import { clinePassProvider } from "./cline-pass/index.ts";
import { kimiCodeGlobalProvider } from "./kimi-code-global/index.ts";
import { liquidProvider } from "./liquid/index.ts";
import { minimaxCnProvider } from "./minimax-cn/index.ts";
import { modularProvider } from "./modular/index.ts";
import { scalewayProvider } from "./scaleway/index.ts";
import { umansProvider } from "./umans/index.ts";
import { verdaProvider } from "./verda/index.ts";
import {
  xiaomiTokenPlanAmsProvider,
  xiaomiTokenPlanCnProvider,
  xiaomiTokenPlanSgpProvider,
} from "./xiaomi-token-plan/index.ts";
import { zhipuCodingPlanProvider } from "./zhipu-coding-plan/index.ts";
import { syntheticProvider } from "./synthetic/index.ts";
import { sambanovaProvider } from "./sambanova/index.ts";
import { hyperbolicProvider } from "./hyperbolic/index.ts";
import { nebiusProvider } from "./nebius/index.ts";
import { parasailProvider } from "./parasail/index.ts";
import {
  cloudflareWorkersAiProvider,
  cloudflareWorkersAiTransport,
} from "./cloudflare-workers-ai/index.ts";
import { snowflakeCortexProvider, snowflakeCortexTransport } from "./snowflake-cortex/index.ts";
import { customChatProviders, customNativeProviders } from "./custom-file/state.ts";
import { customEndpointProvider, customEndpointTransport } from "./custom-endpoint/index.ts";
import { modalProvider, modalTransport } from "./modal/index.ts";
import { bedrockMantleProvider, bedrockMantleTransport } from "./bedrock-mantle/index.ts";
import { llamaCppProvider } from "./llama-cpp/index.ts";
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
import {
  gitlabDuoAgentLogin,
  gitlabDuoAgentProvider,
  gitlabDuoAgentTransport,
} from "./gitlab-duo-agent/index.ts";
import { kiroProvider, kiroTransport } from "./kiro/index.ts";
import { cursorLogin, cursorProvider, cursorTransport } from "./cursor/index.ts";
import { devinLogin, devinProvider, devinTransport } from "./devin/index.ts";
import { githubCopilotDevice, githubCopilotProvider } from "./github-copilot/index.ts";
import {
  copilotEnterpriseDevice,
  copilotEnterpriseTransport,
  githubCopilotEnterpriseProvider,
} from "./github-copilot-enterprise/index.ts";
import {
  gitlabDuoLogin,
  gitlabDuoOpenAiProvider,
  gitlabDuoOpenAiTransport,
  gitlabDuoProvider,
  gitlabDuoTransport,
} from "./gitlab-duo/index.ts";
import { antigravityProvider, type AgentProviderDescriptor } from "./antigravity/index.ts";
import {
  geminiCliLogin,
  geminiCliTransport,
  googleGeminiCliProvider,
} from "./google-gemini-cli/index.ts";
import { googleGeminiProvider, googleVertexProvider } from "./google/index.ts";
import { groqProvider } from "./groq/index.ts";
import { huggingfaceProvider } from "./huggingface/index.ts";
import { kiloProvider } from "./kilo/index.ts";
import { kimiCodeDevice, kimiCodeProvider } from "./kimi-code/index.ts";
import { litellmProvider } from "./litellm/index.ts";
import { lmStudioProvider } from "./lm-studio/index.ts";
import { metaProvider } from "./meta/index.ts";
import { museCodeDevice, museCodeProvider } from "./muse-code/index.ts";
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
import { xaiOauthDevice, xaiOauthProvider } from "./xai-oauth/index.ts";
import { zaiAnthropicProvider } from "./zai/index.ts";
import { zaiLogin } from "./zai/login.ts";

/** Subscription (OAuth plan) descriptors keyed by the stored credential provider id. */
export const SUBSCRIPTIONS = {
  anthropic: anthropicSubscription,
  "openai-codex": openaiSubscription,
} as const;

/** Plan providers signed in with the device code grant, keyed by the stored credential provider id. */
const DEVICE_LOGINS: Readonly<
  Record<string, DeviceFlow | ((binding: CredentialBinding) => DeviceFlow)>
> = {
  "github-copilot": githubCopilotDevice,
  "github-copilot-enterprise": copilotEnterpriseDevice,
  "kimi-code": kimiCodeDevice,
  "muse-code": museCodeDevice,
  "xai-oauth": xaiOauthDevice,
};
export type DeviceLoginProvider = string;
export function isDeviceLogin(provider: string): boolean {
  return Object.hasOwn(DEVICE_LOGINS, provider);
}
/** The device flow of a provider; an Enterprise host's flow depends on the account's own domain. */
export function deviceFlowOf(
  provider: DeviceLoginProvider,
  binding: CredentialBinding,
): DeviceFlow {
  const flow = DEVICE_LOGINS[provider];
  if (flow === undefined) throw new Error("Unsupported subscription login");
  return typeof flow === "function" ? flow(binding) : flow;
}

/** Providers signed in through the browser, keyed by the stored credential provider id. */
export const BROWSER_LOGINS: Readonly<Record<string, BrowserLogin>> = {
  "google-gemini-cli": geminiCliLogin,
  "zai-anthropic": zaiLogin,
  "gitlab-duo": gitlabDuoLogin,
  "gitlab-duo-openai": gitlabDuoLogin,
  "gitlab-duo-agent": gitlabDuoAgentLogin,
  devin: devinLogin,
  cursor: cursorLogin,
};
export function isBrowserLogin(provider: string): boolean {
  return Object.hasOwn(BROWSER_LOGINS, provider);
}

/** Hosts whose wire differs from their dialect's: the account transport hands them the request. */
const HOST_TRANSPORTS: Readonly<Record<string, HostTransport>> = {
  "google-gemini-cli": geminiCliTransport,
  "gitlab-duo": gitlabDuoTransport,
  "gitlab-duo-openai": gitlabDuoOpenAiTransport,
  "gitlab-duo-agent": gitlabDuoAgentTransport,
  "github-copilot-enterprise": copilotEnterpriseTransport,
  devin: devinTransport,
  cursor: cursorTransport,
  kiro: kiroTransport,
  "cloudflare-workers-ai": cloudflareWorkersAiTransport,
  "snowflake-cortex": snowflakeCortexTransport,
  modal: modalTransport,
  "custom-endpoint": customEndpointTransport,
  "bedrock-mantle": bedrockMantleTransport,
};
export function hostTransport(provider: string): HostTransport | undefined {
  return Object.hasOwn(HOST_TRANSPORTS, provider) ? HOST_TRANSPORTS[provider] : undefined;
}

/** API-key and local providers of the OpenAI-style family, in picker order. */
export const CHAT_PROVIDERS: readonly ChatProviderDescriptor[] = [
  xaiProvider,
  xaiOauthProvider,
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
  chutesProvider,
  inceptionProvider,
  zenmuxProvider,
  xiaomiProvider,
  zhipuCodingPlanProvider,
  syntheticProvider,
  sambanovaProvider,
  hyperbolicProvider,
  nebiusProvider,
  parasailProvider,
  cloudflareWorkersAiProvider,
  snowflakeCortexProvider,
  modalProvider,
  bedrockMantleProvider,
  llamaCppProvider,
  kiloProvider,
  opencodeZenProvider,
  opencodeGoProvider,
  litellmProvider,
  customEndpointProvider,
  githubCopilotProvider,
  kimiCodeProvider,
  githubCopilotEnterpriseProvider,
  devinProvider,
  cursorProvider,
  gitlabDuoAgentProvider,
  kiroProvider,
  qwenPortalProvider,
  alibabaCodingPlanProvider,
  alibabaCodingPlanCnProvider,
  scalewayProvider,
  minimaxCnProvider,
  kimiCodeGlobalProvider,
  xiaomiTokenPlanSgpProvider,
  xiaomiTokenPlanAmsProvider,
  xiaomiTokenPlanCnProvider,
  alibabaTokenPlanProvider,
  liquidProvider,
  modularProvider,
  umansProvider,
  verdaProvider,
  clinePassProvider,
];

/** Hosts served by the Responses dialect, in picker order. */
export const RESPONSES_PROVIDERS: readonly NativeProviderDescriptor[] = [
  openaiResponsesProvider,
  xaiResponsesProvider,
  azureResponsesProvider,
  metaProvider,
  sakanaProvider,
  gitlabDuoOpenAiProvider,
  museCodeProvider,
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
  gitlabDuoProvider,
];

/** Hosts served by the GenerateContent dialect, in picker order. */
export const GOOGLE_PROVIDERS: readonly NativeProviderDescriptor[] = [
  googleGeminiProvider,
  googleVertexProvider,
  googleGeminiCliProvider,
];

export const NATIVE_PROVIDERS: readonly NativeProviderDescriptor[] = [
  ...RESPONSES_PROVIDERS,
  ...MESSAGES_PROVIDERS,
  ...GOOGLE_PROVIDERS,
];

/** Vendor agents run as local programs and spoken to over the Agent Client Protocol, in picker order. */
export const AGENT_PROVIDERS: readonly AgentProviderDescriptor[] = [antigravityProvider];

export function agentProvider(id: string): AgentProviderDescriptor | undefined {
  return AGENT_PROVIDERS.find((provider) => provider.id === id);
}

export function nativeProvider(id: string): NativeProviderDescriptor | undefined {
  return (
    NATIVE_PROVIDERS.find((provider) => provider.id === id) ??
    customNativeProviders().find((provider) => provider.id === id)
  );
}

export function chatProvider(id: string): ChatProviderDescriptor | undefined {
  return (
    CHAT_PROVIDERS.find((provider) => provider.id === id) ??
    customChatProviders().find((provider) => provider.id === id)
  );
}
