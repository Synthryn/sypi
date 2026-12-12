import { createHash } from "node:crypto";
import { defineChatProvider } from "../_shared/chat-provider.ts";
import type { DeviceFlow } from "../_shared/device-flow.ts";

const AUTH_HOST = "https://auth.kimi.com";

export const kimiCodeDevice: DeviceFlow = {
  deviceUrl: `${AUTH_HOST}/api/oauth/device_authorization`,
  tokenUrl: `${AUTH_HOST}/api/oauth/token`,
  clientId: "17e5f671-d194-4dfb-9706-5516cb48c098",
  lifetimeSeconds: 3600,
  refreshes: true,
};

/** The plan endpoint tells installs apart by a stable device id; one per account is enough. */
export function kimiCodeHeaders(accountId: string): Record<string, string> {
  return {
    "user-agent": "sypi",
    "x-msh-platform": "sypi",
    "x-msh-device-id": createHash("sha256").update(`sypi:${accountId}`).digest("hex").slice(0, 32),
  };
}

export const kimiCodeProvider = defineChatProvider({
  id: "kimi-code",
  label: "Kimi Code",
  endpoint: "https://api.kimi.com/coding/v1/chat/completions",
  modelsUrl: "https://api.kimi.com/coding/v1/models",
  options: { service: "kimi-code" },
  auth: { envKeys: ["KIMI_API_KEY"], key: "required" },
  login: "device-code",
  headers: kimiCodeHeaders,
  defaultModel: "kimi-for-coding",
  catalogs: {
    "models.dev": "kimi-code-plan-cn",
    "pi.dev": "kimi-coding",
    openrouter: "moonshotai",
  },
  quirks: [
    "the Kimi Code plan, not the pay-as-you-go Moonshot platform (a separate provider)",
    "sign in with the device code, or paste a Kimi Code API key",
    "the host's own model listing is authoritative once reachable",
  ],
});
