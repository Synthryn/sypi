import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const coreweaveProvider = defineChatProvider({
  id: "coreweave",
  label: "CoreWeave Serverless Inference",
  endpoint: "https://api.inference.wandb.ai/v1/chat/completions",
  modelsUrl: "https://api.inference.wandb.ai/v1/models",
  transport: "json",
  // Billing is scoped to a team and project the account has to name.
  options: null,
  requires: ["team", "project"],
  auth: { envKeys: ["COREWEAVE_API_KEY", "WANDB_API_KEY"], key: "required" },
  models: [
    builtInModel("openai/gpt-oss-120b", {
      name: "GPT-OSS 120B",
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("zai-org/GLM-5.1", { name: "GLM-5.1" }),
  ],
  quirks: [
    "every request and listing carries an OpenAI-Project header of team/project",
    "answers are read as one JSON document (no streaming); reasoning controls are unsupported",
  ],
});
