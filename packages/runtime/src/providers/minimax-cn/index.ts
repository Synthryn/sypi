import { defineChatProvider } from "../_shared/chat-provider.ts";

/** MiniMax pay-as-you-go on the China platform: https://platform.minimaxi.com/docs/api-reference/text-openai-api */
export const minimaxCnProvider = defineChatProvider({
  id: "minimax-cn",
  label: "MiniMax (China)",
  endpoint: "https://api.minimax.cn/v1/chat/completions",
  modelsUrl: "https://api.minimax.cn/v1/models",
  options: { service: "minimax-cn" },
  auth: { envKeys: ["MINIMAX_CN_API_KEY"], key: "required" },
  defaultModel: "MiniMax-M3.1-Flash",
  catalogs: { openrouter: "minimax" },
  quirks: [
    "China platform key and host; the international platform is the separate minimax provider",
    "thinking stays inside content unless reasoning_split is asked for, so a reasoning delta is refused rather than guessed",
  ],
});
