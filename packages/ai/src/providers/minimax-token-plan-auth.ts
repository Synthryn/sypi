import type { ApiKeyAuth } from "../auth/types.ts";

export function minimaxTokenPlanAuth(
  name: string,
  envVar: string,
  subscriptionUrl: string,
): ApiKeyAuth {
  return {
    name,
    login: async (interaction) => {
      interaction.notify({
        type: "info",
        message: "minimax: subscribe to Token Plan and copy your MiniMax API key",
        links: [{ url: subscriptionUrl, label: "open MiniMax Token Plan" }],
      });
      let key = "";
      while (key.trim() === "") {
        key = await interaction.prompt({
          type: "secret",
          message: "minimax: paste your MiniMax Token Plan API key",
          placeholder: "sk-...",
        });
        if (key.trim() === "") {
          interaction.notify({ type: "info", message: "minimax: an API key is required" });
        }
      }
      return { type: "api_key", key: key.trim() };
    },
    resolve: async ({ ctx, credential }) => {
      if (credential?.key) {
        return { auth: { apiKey: credential.key }, source: "stored credential" };
      }
      const value = await ctx.env(envVar);
      return value ? { auth: { apiKey: value }, source: envVar } : undefined;
    },
  };
}
