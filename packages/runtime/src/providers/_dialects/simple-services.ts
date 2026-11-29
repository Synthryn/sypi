/**
 * OpenAI-compatible hosts the Chat Completions dialect serves with no per-host request settings:
 * a bearer key, a fixed endpoint, streamed SSE with a final usage chunk. `reasoningFields` lists the
 * delta fields the host streams its chain of thought in (first entry is the one echoed back in
 * history); a host that reports none gets its reasoning refused as an unsupported field.
 */
export const SIMPLE_CHAT_SERVICES = {
  xai: {
    endpoint: "https://api.x.ai/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  siliconflow: {
    endpoint: "https://api.siliconflow.com/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  baseten: {
    endpoint: "https://inference.baseten.co/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  huggingface: {
    endpoint: "https://router.huggingface.co/v1/chat/completions",
    reasoningFields: ["reasoning_content", "reasoning"],
  },
  minimax: {
    endpoint: "https://api.minimax.io/v1/chat/completions",
    reasoningFields: [],
  },
  qianfan: {
    endpoint: "https://qianfan.baidubce.com/v2/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  aimlapi: {
    endpoint: "https://api.aimlapi.com/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  nanogpt: {
    endpoint: "https://nano-gpt.com/api/v1/chat/completions",
    reasoningFields: ["reasoning_content", "reasoning"],
  },
  aiand: {
    endpoint: "https://api.aiand.com/v1/chat/completions",
    reasoningFields: ["reasoning_content", "reasoning"],
  },
  "wafer-serverless": {
    endpoint: "https://pass.wafer.ai/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "ollama-cloud": {
    endpoint: "https://ollama.com/v1/chat/completions",
    reasoningFields: ["reasoning"],
  },
  kilo: {
    endpoint: "https://api.kilo.ai/api/gateway/chat/completions",
    reasoningFields: ["reasoning_content", "reasoning"],
  },
  "opencode-zen": {
    endpoint: "https://opencode.ai/zen/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "opencode-go": {
    endpoint: "https://opencode.ai/inference/go/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "github-copilot": {
    endpoint: "https://api.githubcopilot.com/chat/completions",
    reasoningFields: ["reasoning_text", "reasoning_content"],
  },
  "kimi-code": {
    endpoint: "https://api.kimi.com/coding/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "qwen-portal": {
    endpoint: "https://portal.qwen.ai/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "alibaba-coding-plan": {
    endpoint: "https://coding-intl.dashscope.aliyuncs.com/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "alibaba-coding-plan-cn": {
    endpoint: "https://coding.dashscope.aliyuncs.com/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  chutes: {
    endpoint: "https://llm.chutes.ai/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  inception: {
    endpoint: "https://api.inceptionlabs.ai/v1/chat/completions",
    reasoningFields: [],
  },
  zenmux: {
    endpoint: "https://zenmux.ai/api/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  xiaomi: {
    endpoint: "https://api.xiaomimimo.com/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "zhipu-coding-plan": {
    endpoint: "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  synthetic: {
    endpoint: "https://api.synthetic.new/openai/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  sambanova: {
    endpoint: "https://api.sambanova.ai/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  hyperbolic: {
    endpoint: "https://api.hyperbolic.xyz/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  nebius: {
    endpoint: "https://api.tokenfactory.nebius.com/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  parasail: {
    endpoint: "https://api.parasail.io/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  devin: {
    endpoint: "https://server.codeium.com/exa.api_server_pb.ApiServerService/GetChatMessage",
    reasoningFields: ["reasoning_content"],
  },
  cursor: {
    endpoint: "https://api2.cursor.sh/agent.v1.AgentService/RunSSE",
    reasoningFields: ["reasoning_content"],
  },
  "cloudflare-workers-ai": {
    endpoint: "https://cloudflare-workers-ai.invalid/v1/chat/completions",
    reasoningFields: ["reasoning_content"],
  },
  "snowflake-cortex": {
    endpoint: "https://snowflake-cortex.invalid/v1/chat/completions",
    reasoningFields: [],
  },
  modal: {
    endpoint: "https://modal.invalid/v1/chat/completions",
    reasoningFields: ["reasoning_content", "reasoning"],
  },
  "bedrock-mantle": {
    endpoint: "https://bedrock-mantle.invalid/v1/chat/completions",
    reasoningFields: ["reasoning", "reasoning_content"],
  },
} as const satisfies Record<
  string,
  { readonly endpoint: string; readonly reasoningFields: readonly string[] }
>;

export type SimpleChatService = keyof typeof SIMPLE_CHAT_SERVICES;

export function isSimpleChatService(service: string): service is SimpleChatService {
  return Object.hasOwn(SIMPLE_CHAT_SERVICES, service);
}

/** Plan hosts whose models take a boolean `enable_thinking` switch in the request body. */
export function isAlibabaService(
  service: string,
): service is "alibaba-coding-plan" | "alibaba-coding-plan-cn" {
  return service === "alibaba-coding-plan" || service === "alibaba-coding-plan-cn";
}
