import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import type { DeviceFlow } from "../_shared/device-flow.ts";

/** Identity the Copilot API expects on every request; chat traffic uses the chat surface id. */
const COPILOT_HEADERS = {
  "user-agent": "sypi",
  "editor-version": "sypi",
  "copilot-integration-id": "copilot-chat",
  "openai-intent": "conversation-agent",
  "x-github-api-version": "2026-08-01",
} as const;

/** GitHub's device login yields a long-lived token the Copilot API takes directly as a bearer. */
export const githubCopilotDevice: DeviceFlow = {
  deviceUrl: "https://github.com/login/device/code",
  tokenUrl: "https://github.com/login/oauth/access_token",
  clientId: "Ov23li8tweQw6odWQebz",
  scope: "read:user",
  headers: { "user-agent": "sypi" },
  lifetimeSeconds: 10 * 365 * 86_400,
  refreshes: false,
};

export const githubCopilotProvider = defineChatProvider({
  id: "github-copilot",
  label: "GitHub Copilot",
  endpoint: "https://api.githubcopilot.com/chat/completions",
  modelsUrl: "https://api.githubcopilot.com/models",
  modelsHeaders: COPILOT_HEADERS,
  options: { service: "github-copilot" },
  auth: { envKeys: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"], key: "required" },
  login: "device-code",
  headers: () => COPILOT_HEADERS,
  models: [
    builtInModel("gpt-4.1", { name: "GPT-4.1" }),
    builtInModel("claude-sonnet-4.5", { name: "Claude Sonnet 4.5" }),
  ],
  quirks: [
    "sign in with the device code, or paste a GitHub token that holds a Copilot seat",
    "individual github.com accounts only; Enterprise hosts need their own API address and are not registered",
    "the model list depends on the plan and organization policy; the host's own listing is authoritative",
  ],
});
