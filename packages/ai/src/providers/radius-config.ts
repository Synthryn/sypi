import type { OAuthCredential } from "../auth/types.ts";
import type { Model, ThinkingLevelMap } from "../types.ts";
import { safeFetchText, type SafeFetchIO } from "../utils/safe-fetch.ts";

export const DEFAULT_RADIUS_GATEWAY = "https://radius.pi.dev";

export type RadiusGatewayModel = {
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevelMap?: ThinkingLevelMap;
  input: ("text" | "image")[];
  cost: Model<"pi-messages">["cost"];
  contextWindow: number;
  maxTokens: number;
};

export type RadiusGatewayConfig = {
  baseUrl: string;
  models: RadiusGatewayModel[];
};

export type RadiusOAuthCredential = OAuthCredential & {
  gatewayConfig?: RadiusGatewayConfig;
};

function isRadiusGatewayModel(value: unknown): value is RadiusGatewayModel {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const model = value as Partial<RadiusGatewayModel>;
  return (
    typeof model.id === "string" &&
    typeof model.name === "string" &&
    typeof model.reasoning === "boolean" &&
    Array.isArray(model.input) &&
    typeof model.cost === "object" &&
    model.cost !== null &&
    !Array.isArray(model.cost) &&
    typeof model.contextWindow === "number" &&
    typeof model.maxTokens === "number"
  );
}

function sanitizeRadiusGatewayConfig(config: unknown): RadiusGatewayConfig | undefined {
  if (typeof config !== "object" || config === null || Array.isArray(config)) return undefined;
  const { baseUrl, models } = config as Partial<RadiusGatewayConfig>;
  if (typeof baseUrl !== "string" || !Array.isArray(models)) return undefined;
  return {
    baseUrl,
    models: models.filter(isRadiusGatewayModel).map((model) => ({ ...model })),
  };
}

export function normalizeRadiusGatewayUrl(value: string): string {
  const withScheme = /^https?:\/\//iu.test(value) ? value : `https://${value}`;
  return withScheme.replace(/\/+$/u, "");
}

export function getRadiusCredentialConfig(
  credential: OAuthCredential | undefined,
): RadiusGatewayConfig | undefined {
  return sanitizeRadiusGatewayConfig(
    (credential as RadiusOAuthCredential | undefined)?.gatewayConfig,
  );
}

export function getRadiusModelsFromConfig(
  providerId: string,
  config: RadiusGatewayConfig,
): Model<"pi-messages">[] {
  return config.models.map((model) => ({
    ...model,
    api: "pi-messages",
    provider: providerId,
    baseUrl: config.baseUrl,
  }));
}

export function getRadiusModels(
  providerId: string,
  credential: OAuthCredential | undefined,
): Model<"pi-messages">[] {
  const config = getRadiusCredentialConfig(credential);
  return config ? getRadiusModelsFromConfig(providerId, config) : [];
}

function truncateHttpBody(body: string): string {
  const trimmed = body.trim();
  return trimmed.length > 512 ? `${trimmed.slice(0, 512)}…` : trimmed;
}

/**
 * The gateway is provider configuration carrying a bearer token, so the catalog
 * request goes through the guarded fetch rather than raw `fetch`. The gateway
 * itself may be self-hosted on loopback or a LAN, so its own address is allowed;
 * what the guard stops is the request being walked somewhere else - a redirect
 * into the operator's network is refused, the cloud instance-metadata range is
 * refused outright, and the token is dropped the moment a hop leaves the gateway
 * origin that issued it instead of being handed to whoever the gateway names.
 */
export async function loadRadiusGatewayConfig(
  gateway: string,
  apiKey?: string,
  signal?: AbortSignal,
  io?: SafeFetchIO,
): Promise<RadiusGatewayConfig> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const response = await safeFetchText(
    {
      url: new URL("/v1/config", gateway),
      headers,
      allowPrivateDestination: true,
      ...(signal === undefined ? {} : { signal }),
    },
    io,
  );
  if (!response.ok) {
    throw new Error(
      `Could not load Radius config from ${gateway}: ${response.status}: ${truncateHttpBody(response.text)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    throw new Error(`Invalid Radius config from ${gateway}`);
  }
  const config = sanitizeRadiusGatewayConfig(parsed);
  if (!config) throw new Error(`Invalid Radius config from ${gateway}`);
  return config;
}
