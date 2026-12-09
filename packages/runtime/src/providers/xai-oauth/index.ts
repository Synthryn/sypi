import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";
import type { DeviceFlow } from "../_shared/device-flow.ts";

const AUTH_HOST = "https://auth.x.ai";

/** SuperGrok / X Premium+ sign-in by device code, as the grok CLI does it. */
export const xaiOauthDevice: DeviceFlow = {
  deviceUrl: `${AUTH_HOST}/oauth2/device/code`,
  tokenUrl: `${AUTH_HOST}/oauth2/token`,
  clientId: "b1a00492-073a-47ea-816f-4c329264a828",
  scope: "openid profile email offline_access grok-cli:access api:access",
  lifetimeSeconds: 3600,
  refreshes: true,
};

export const xaiOauthProvider = defineChatProvider({
  id: "xai-oauth",
  label: "xAI Grok",
  endpoint: "https://api.x.ai/v1/chat/completions",
  modelsUrl: "https://api.x.ai/v1/models",
  options: { service: "xai" },
  auth: { envKeys: ["XAI_OAUTH_TOKEN"], key: "required" },
  login: "device-code",
  models: [
    builtInModel("grok-4.6", { name: "Grok 4.6", reasoning: effortLadder("low", "high") }),
    builtInModel("grok-code-fast-1", { name: "Grok Code Fast 1", contextWindow: 256_000 }),
  ],
  quirks: [
    "the SuperGrok or X Premium+ plan, not the pay-as-you-go xAI API (a separate provider)",
    "sign in with the device code, or paste an xAI access token",
  ],
});
