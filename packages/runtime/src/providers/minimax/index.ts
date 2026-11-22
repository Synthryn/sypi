import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const minimaxProvider = defineChatProvider({
  id: "minimax",
  label: "MiniMax",
  endpoint: "https://api.minimax.io/v1/chat/completions",
  modelsUrl: "https://api.minimax.io/v1/models",
  options: { service: "minimax" },
  auth: { envKeys: ["MINIMAX_API_KEY"], key: "required" },
  models: [
    builtInModel("MiniMax-M3", { name: "MiniMax M3" }),
    builtInModel("MiniMax-M2", { name: "MiniMax M2" }),
  ],
  quirks: [
    "reasoning is not a separate field on this route: a reasoning delta is refused rather than guessed",
    "international endpoint; the China platform uses a different host and is not registered",
  ],
});
