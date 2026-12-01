import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import type { DeviceFlow } from "../_shared/device-flow.ts";
import type { CredentialBinding } from "../_shared/credentials.ts";
import {
  NO_REDIRECT,
  refuseDestination,
  type HostContext,
  type HostRequest,
  type HostTransport,
} from "../_shared/host-transport.ts";

const PERSONAL_CHAT = "https://api.githubcopilot.com/chat/completions";
/** A GitHub Enterprise host: a name with at least one dot, never the public github.com. */
const DOMAIN =
  /^(?!(?:api\.|www\.)?github\.com$)(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;

/** The Enterprise host an account was created for, from its `route.domain` setting. */
function enterpriseDomain(binding: Pick<CredentialBinding, "optionsJson">): string {
  const route = parseJsonObject(binding.optionsJson ?? "{}", "Provider options")["route"];
  const domain = isRecord(route) ? route["domain"] : undefined;
  if (typeof domain !== "string" || !DOMAIN.test(domain))
    throw new Error("GitHub Copilot Enterprise needs a valid route.domain setting");
  return domain;
}

/**
 * Enterprise instances run their own OAuth registry, so the login uses the GitHub-owned Copilot CLI
 * client against the instance's host rather than the github.com registration personal accounts use.
 */
export function copilotEnterpriseDevice(binding: CredentialBinding): DeviceFlow {
  const domain = enterpriseDomain(binding);
  return {
    deviceUrl: `https://${domain}/login/device/code`,
    tokenUrl: `https://${domain}/login/oauth/access_token`,
    clientId: "Ov23ctDVkRmgkPke0Mmm",
    scope: "read:user",
    headers: { "user-agent": "sypi" },
    lifetimeSeconds: 10 * 365 * 86_400,
    refreshes: false,
  };
}

/** The chat dialect keeps posting to the personal address; the instance's own host receives it. */
export const copilotEnterpriseTransport: HostTransport = {
  label: "GitHub Copilot Enterprise",
  accepts: (url) => url === PERSONAL_CHAT,
  routeSettings: { domain: DOMAIN },
  async send(request: HostRequest, context: HostContext): Promise<Response> {
    if (request.url !== PERSONAL_CHAT) return refuseDestination("GitHub Copilot Enterprise");
    const domain = context.settings["domain"] ?? "";
    if (!DOMAIN.test(domain)) throw new Error("GitHub Copilot Enterprise needs a valid domain");
    const host = domain.startsWith("copilot-api.") ? domain : `copilot-api.${domain}`;
    return context.fetcher(`https://${host}/chat/completions`, {
      ...NO_REDIRECT,
      method: request.method,
      headers: request.headers,
      body: request.body ?? null,
      signal: request.signal ?? null,
    });
  },
};

const COPILOT_HEADERS = {
  "user-agent": "sypi",
  "editor-version": "sypi",
  "copilot-integration-id": "copilot-chat",
  "openai-intent": "conversation-agent",
  "x-github-api-version": "2026-08-01",
} as const;

export const githubCopilotEnterpriseProvider = defineChatProvider({
  id: "github-copilot-enterprise",
  label: "GitHub Copilot Enterprise",
  endpoint: PERSONAL_CHAT,
  options: { service: "github-copilot" },
  requires: ["route.domain"],
  auth: { envKeys: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"], key: "required" },
  login: "device-code",
  headers: () => COPILOT_HEADERS,
  models: [
    builtInModel("gpt-4.1", { name: "GPT-4.1" }),
    builtInModel("claude-sonnet-4.5", { name: "Claude Sonnet 4.5" }),
  ],
  quirks: [
    "for a GitHub Enterprise Cloud or Server instance: set route.domain to its host (for example octo.ghe.com)",
    "requests go to copilot-api.<domain>; the device sign-in runs against <domain> with the Copilot CLI client",
    "the model list depends on the organization's policy; no listing is read, so type the model id you are entitled to",
  ],
});
