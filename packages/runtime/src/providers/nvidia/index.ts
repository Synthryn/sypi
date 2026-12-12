import { defineChatProvider } from "../_shared/chat-provider.ts";

export const nvidiaProvider = defineChatProvider({
  id: "nvidia",
  label: "NVIDIA",
  endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
  modelsUrl: "https://integrate.api.nvidia.com/v1/models",
  options: { service: "nvidia" },
  auth: { envKeys: ["NVIDIA_API_KEY"], key: "required" },
  defaultModel: "nvidia/llama-3.1-nemotron-70b-instruct",
  quirks: [
    "any reasoning-prefixed field in a chunk, choice or delta is refused (fail closed)",
    "no stream_options and no reasoning controls",
  ],
});
