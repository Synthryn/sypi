import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

/** Xiaomi MiMo Token Plan, one cluster per region: https://mimo.mi.com/docs/en-US/tokenplan/quick-access */
function tokenPlan(region: "sgp" | "ams" | "cn", label: string) {
  const host = `https://token-plan-${region}.xiaomimimo.com/v1`;
  return defineChatProvider({
    id: `xiaomi-token-plan-${region}`,
    label: `Xiaomi MiMo Token Plan (${label})`,
    endpoint: `${host}/chat/completions`,
    modelsUrl: `${host}/models`,
    options: { service: `xiaomi-token-plan-${region}` },
    auth: { envKeys: [`XIAOMI_TOKEN_PLAN_${region.toUpperCase()}_API_KEY`], key: "required" },
    models: [
      builtInModel("mimo-v2.6-pro", {
        name: "MiMo V2.6 Pro",
        contextWindow: 1_048_576,
        maxOutputTokens: 131_072,
        vision: true,
      }),
      builtInModel("mimo-v2.6-flash", {
        name: "MiMo V2.6 Flash",
        contextWindow: 1_048_576,
        maxOutputTokens: 131_072,
        vision: true,
      }),
    ],
    quirks: [
      `the ${label} cluster; a Token Plan key (tp- or ttp-) is valid on the cluster of its subscription only`,
      "Token Plan keys and pay-as-you-go keys (sk-) are not interchangeable; the pay-as-you-go host is the xiaomi provider",
      "reasoning streams in delta.reasoning_content",
    ],
  });
}

export const xiaomiTokenPlanSgpProvider = tokenPlan("sgp", "Singapore");
export const xiaomiTokenPlanAmsProvider = tokenPlan("ams", "Europe");
export const xiaomiTokenPlanCnProvider = tokenPlan("cn", "China");
