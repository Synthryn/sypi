import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const zhipuCodingPlanProvider = defineChatProvider({
  id: "zhipu-coding-plan",
  label: "Zhipu Coding Plan",
  endpoint: "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
  options: { service: "zhipu-coding-plan" },
  auth: { envKeys: ["ZHIPU_API_KEY"], key: "required" },
  models: [builtInModel("glm-4.6", { name: "GLM 4.6" })],
  quirks: [
    "the mainland GLM coding plan endpoint; the host has no model listing, so the built-in roster is used",
  ],
});
