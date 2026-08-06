/**
 * GitHub Copilot OAuth flow
 */

import { GITHUB_COPILOT_MODELS } from "../../providers/github-copilot.models.ts";
import type { AuthInteraction, OAuthAuth, OAuthCredential } from "../types.ts";
import { pollOAuthDeviceCodeFlow } from "./device-code.ts";
import { oauthError } from "./error.ts";
import { SYPI_PROVIDER_USER_AGENT } from "../../provider-identity.ts";

const CLIENT_ID = "Iv1.b507a08c87ecfe98";

const COPILOT_HEADERS = {
  "User-Agent": SYPI_PROVIDER_USER_AGENT,
} as const;
const COPILOT_API_VERSION = "2026-06-01";

type DeviceCodeResponse = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  interval?: number;
  expires_in: number;
};

type DeviceTokenSuccessResponse = {
  access_token: string;
  token_type?: string;
  scope?: string;
};

type DeviceTokenErrorResponse = {
  error: string;
  error_description?: string;
  interval?: number;
};

function normalizeDomain(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return url.hostname;
  } catch {
    return null;
  }
}

function getUrls(domain: string): {
  deviceCodeUrl: string;
  accessTokenUrl: string;
  copilotTokenUrl: string;
} {
  return {
    deviceCodeUrl: `https://${domain}/login/device/code`,
    accessTokenUrl: `https://${domain}/login/oauth/access_token`,
    copilotTokenUrl: `https://api.${domain}/copilot_internal/v2/token`,
  };
}

/**
 * Parse the proxy-ep from a Copilot token and convert to API base URL.
 * Token format: tid=...;exp=...;proxy-ep=proxy.individual.githubcopilot.com;...
 * Returns API URL like https://api.individual.githubcopilot.com
 */
function getBaseUrlFromToken(token: string): string | null {
  const match = token.match(/proxy-ep=([^;]+)/);
  if (!match) return null;
  const proxyHost = match[1];
  // Convert proxy.xxx to api.xxx
  const apiHost = proxyHost.replace(/^proxy\./, "api.");
  return `https://${apiHost}`;
}

function getGitHubCopilotBaseUrl(token?: string, enterpriseDomain?: string): string {
  // If we have a token, extract the base URL from proxy-ep
  if (token) {
    const urlFromToken = getBaseUrlFromToken(token);
    if (urlFromToken) return urlFromToken;
  }
  // Fallback for enterprise or if token parsing fails
  if (enterpriseDomain) return `https://copilot-api.${enterpriseDomain}`;
  return "https://api.individual.githubcopilot.com";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function isSelectableCopilotModel(item: Record<string, unknown>): boolean {
  const policy = asRecord(item.policy);
  const capabilities = asRecord(item.capabilities);
  const supports = asRecord(capabilities?.supports);
  return (
    item.model_picker_enabled === true &&
    policy?.state !== "disabled" &&
    supports?.tool_calls !== false
  );
}

function parseAvailableCopilotModelIds(raw: unknown): string[] {
  const data = asRecord(raw)?.data;
  if (!Array.isArray(data)) {
    throw new Error("Invalid Copilot models response");
  }

  const ids: string[] = [];
  for (const rawItem of data) {
    const item = asRecord(rawItem);
    const id = item?.id;
    if (typeof id === "string" && item && isSelectableCopilotModel(item)) {
      ids.push(id);
    }
  }
  return ids;
}

async function fetchAvailableGitHubCopilotModelIds(
  copilotToken: string,
  enterpriseDomain?: string,
): Promise<string[]> {
  const baseUrl = getGitHubCopilotBaseUrl(copilotToken, enterpriseDomain);
  const raw = await fetchJson(`${baseUrl}/models`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${copilotToken}`,
      ...COPILOT_HEADERS,
      "X-GitHub-Api-Version": COPILOT_API_VERSION,
    },
    signal: AbortSignal.timeout(5000),
  });
  return parseAvailableCopilotModelIds(raw);
}

async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  if (!response.ok) {
    await response.body?.cancel();
    throw oauthError("GitHub Copilot request failed", response.status);
  }
  return response.json();
}

async function startDeviceFlow(domain: string): Promise<DeviceCodeResponse> {
  const urls = getUrls(domain);
  const data = await fetchJson(urls.deviceCodeUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": SYPI_PROVIDER_USER_AGENT,
    },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      scope: "read:user",
    }),
  });

  if (!data || typeof data !== "object") {
    throw new Error("Invalid device code response");
  }

  const deviceCode = (data as Record<string, unknown>).device_code;
  const userCode = (data as Record<string, unknown>).user_code;
  const verificationUri = (data as Record<string, unknown>).verification_uri;
  const interval = (data as Record<string, unknown>).interval;
  const expiresIn = (data as Record<string, unknown>).expires_in;

  if (
    typeof deviceCode !== "string" ||
    typeof userCode !== "string" ||
    typeof verificationUri !== "string" ||
    (interval !== undefined && typeof interval !== "number") ||
    typeof expiresIn !== "number"
  ) {
    throw new Error("Invalid device code response fields");
  }

  // The verification URI is opened in the user's browser and to prevent `open` from
  // opening an executable or similar, we force it to be a URL.
  let parsedUri: URL;
  try {
    parsedUri = new URL(verificationUri);
  } catch {
    throw new Error("Untrusted verification_uri in device code response");
  }
  if (parsedUri.protocol !== "https:" && parsedUri.protocol !== "http:") {
    throw new Error("Untrusted verification_uri in device code response");
  }

  return {
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: parsedUri.href,
    interval,
    expires_in: expiresIn,
  };
}

async function pollForGitHubAccessToken(
  domain: string,
  device: DeviceCodeResponse,
  signal?: AbortSignal,
): Promise<string> {
  const urls = getUrls(domain);
  return pollOAuthDeviceCodeFlow<string>({
    intervalSeconds: device.interval,
    expiresInSeconds: device.expires_in,
    waitBeforeFirstPoll: true,
    signal,
    poll: async () => {
      const raw = await fetchJson(urls.accessTokenUrl, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": SYPI_PROVIDER_USER_AGENT,
        },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          device_code: device.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }),
      });

      if (
        raw &&
        typeof raw === "object" &&
        typeof (raw as DeviceTokenSuccessResponse).access_token === "string"
      ) {
        return { status: "complete", value: (raw as DeviceTokenSuccessResponse).access_token };
      }

      if (
        raw &&
        typeof raw === "object" &&
        typeof (raw as DeviceTokenErrorResponse).error === "string"
      ) {
        const { error, interval } = raw as DeviceTokenErrorResponse;
        if (error === "authorization_pending") {
          return { status: "pending" };
        }

        if (error === "slow_down") {
          return {
            status: "slow_down",
            intervalSeconds: typeof interval === "number" ? interval : undefined,
          };
        }

        return {
          status: "failed",
          message: oauthError("GitHub Copilot device flow failed").message,
        };
      }

      return { status: "failed", message: "Invalid device token response" };
    },
  });
}

async function refreshGitHubCopilotAccessToken(
  refreshToken: string,
  enterpriseDomain?: string,
): Promise<OAuthCredential> {
  const domain = enterpriseDomain || "github.com";
  const urls = getUrls(domain);

  const raw = await fetchJson(urls.copilotTokenUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${refreshToken}`,
      ...COPILOT_HEADERS,
    },
  });

  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid Copilot token response");
  }

  const token = (raw as Record<string, unknown>).token;
  const expiresAt = (raw as Record<string, unknown>).expires_at;

  if (typeof token !== "string" || typeof expiresAt !== "number") {
    throw new Error("Invalid Copilot token response fields");
  }

  return {
    type: "oauth",
    refresh: refreshToken,
    access: token,
    expires: expiresAt * 1000 - 5 * 60 * 1000,
    enterpriseUrl: enterpriseDomain,
  };
}

/**
 * Attach the account's model catalog to a credential that is already valid.
 *
 * Discovery is a follow-up call, not part of the token exchange: it carries a
 * short timeout, so a slow network fails it while the credential itself is
 * sound. Losing the catalog must therefore never lose the credential. A failed
 * discovery keeps whatever catalog the credential already carried, so a
 * refresh cannot silently widen the model list either.
 */
async function withAvailableModelIds(
  credentials: OAuthCredential,
  enterpriseDomain: string | undefined,
  previousModelIds: unknown,
): Promise<OAuthCredential> {
  try {
    return {
      ...credentials,
      availableModelIds: await fetchAvailableGitHubCopilotModelIds(
        credentials.access,
        enterpriseDomain,
      ),
    };
  } catch {
    return previousModelIds === undefined
      ? credentials
      : { ...credentials, availableModelIds: previousModelIds };
  }
}

/**
 * Refresh GitHub Copilot token
 */
async function refreshGitHubCopilotToken(
  refreshToken: string,
  enterpriseDomain: string | undefined,
  previousModelIds: unknown,
): Promise<OAuthCredential> {
  const credentials = await refreshGitHubCopilotAccessToken(refreshToken, enterpriseDomain);
  return withAvailableModelIds(credentials, enterpriseDomain, previousModelIds);
}

/**
 * Enable a model for the user's GitHub Copilot account.
 * This is required for some models (like Claude, Grok) before they can be used.
 */
async function enableGitHubCopilotModel(
  token: string,
  modelId: string,
  enterpriseDomain?: string,
): Promise<boolean> {
  const baseUrl = getGitHubCopilotBaseUrl(token, enterpriseDomain);
  const url = `${baseUrl}/models/${modelId}/policy`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...COPILOT_HEADERS,
        "openai-intent": "chat-policy",
        "x-interaction-type": "chat-policy",
      },
      body: JSON.stringify({ state: "enabled" }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Enable all known GitHub Copilot models that may require policy acceptance,
 * returning the ids still awaiting it. Login succeeds either way — the account
 * is valid — but a model whose policy was not accepted stays unusable, so the
 * caller has to be able to say which ones.
 */
async function enableAllGitHubCopilotModels(
  token: string,
  enterpriseDomain?: string,
): Promise<string[]> {
  const models = Object.values(GITHUB_COPILOT_MODELS);
  const results = await Promise.all(
    models.map(async (model) => ({
      id: model.id,
      enabled: await enableGitHubCopilotModel(token, model.id, enterpriseDomain),
    })),
  );
  return results.filter((result) => !result.enabled).map((result) => result.id);
}

async function loginGitHubCopilot(interaction: AuthInteraction): Promise<OAuthCredential> {
  const input = await interaction.prompt({
    type: "text",
    message: "GitHub Enterprise URL/domain (blank for github.com)",
    placeholder: "company.ghe.com",
  });
  if (interaction.signal?.aborted) throw new Error("Login cancelled");

  const trimmed = input.trim();
  const enterpriseDomain = normalizeDomain(input);
  if (trimmed && !enterpriseDomain) throw new Error("Invalid GitHub Enterprise URL/domain");
  const domain = enterpriseDomain || "github.com";

  const device = await startDeviceFlow(domain);
  interaction.notify({
    type: "device_code",
    userCode: device.user_code,
    verificationUri: device.verification_uri,
    intervalSeconds: device.interval,
    expiresInSeconds: device.expires_in,
  });

  const githubAccessToken = await pollForGitHubAccessToken(domain, device, interaction.signal);
  const credentials = await refreshGitHubCopilotAccessToken(
    githubAccessToken,
    enterpriseDomain ?? undefined,
  );
  interaction.notify({ type: "progress", message: "enabling models..." });
  const notEnabled = await enableAllGitHubCopilotModels(
    credentials.access,
    enterpriseDomain ?? undefined,
  );
  if (notEnabled.length > 0) {
    interaction.notify({
      type: "progress",
      message: `could not enable ${notEnabled.join(", ")}; accept the model policy in GitHub Copilot settings to use them`,
    });
  }
  return withAvailableModelIds(credentials, enterpriseDomain ?? undefined, undefined);
}

function copilotEnterpriseDomain(credential: OAuthCredential): string | undefined {
  const enterpriseUrl = credential.enterpriseUrl;
  if (typeof enterpriseUrl !== "string" || !enterpriseUrl) return undefined;
  return normalizeDomain(enterpriseUrl) ?? undefined;
}

export const githubCopilotOAuth: OAuthAuth = {
  name: "GitHub Copilot",
  login: loginGitHubCopilot,
  refresh: (credential) =>
    refreshGitHubCopilotToken(
      credential.refresh,
      copilotEnterpriseDomain(credential),
      credential.availableModelIds,
    ),

  /** Derive the credential-specific proxy endpoint for each request. */
  async toAuth(credential) {
    return {
      apiKey: credential.access,
      baseUrl: getGitHubCopilotBaseUrl(credential.access, copilotEnterpriseDomain(credential)),
    };
  },
};
