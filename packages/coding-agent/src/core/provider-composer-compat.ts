import { type Api, type Model, type ProviderHeaders } from "@synthryn/sypi-ai";
import type { ModelsJsonProvider } from "./model-config.ts";
import type { ProviderConfigInput } from "./provider-composer-types.ts";
import {
  getConfigValueEnvVarNames,
  isCommandConfigValue,
  isConfigValueConfigured,
  resolveHeadersOrThrow,
} from "./resolve-config-value.ts";

export type AuthStatus = {
  configured: boolean;
  source?:
    | "stored"
    | "runtime"
    | "environment"
    | "fallback"
    | "models_json_key"
    | "models_json_command";
  label?: string;
};

export interface CompatibilityRequestConfig {
  headers?: ProviderHeaders;
  authHeader: boolean;
}

export function configuredHeaders(
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): Record<string, string> | undefined {
  if (!config?.headers && !extension?.headers) return undefined;
  return { ...config?.headers, ...extension?.headers };
}

function rawModelHeaders(
  model: Model<Api>,
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): Record<string, string> | undefined {
  const definition = config?.models?.find((entry) => entry.id === model.id);
  const extensionModel = extension?.models?.find((entry) => entry.id === model.id);
  const headers = {
    ...config?.modelOverrides?.[model.id]?.headers,
    ...definition?.headers,
    ...extensionModel?.headers,
  };
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function resolveConfiguredModelHeaders(
  model: Model<Api>,
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
  env?: Record<string, string>,
): Record<string, string> | undefined {
  return resolveHeadersOrThrow(
    rawModelHeaders(model, config, extension),
    `model "${model.provider}/${model.id}"`,
    env,
  );
}

export function resolveCompatibilityRequestConfig(
  model: Model<Api>,
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): CompatibilityRequestConfig {
  const configured = resolveHeadersOrThrow(
    { ...configuredHeaders(config, extension), ...rawModelHeaders(model, config, extension) },
    `model "${model.provider}/${model.id}"`,
  );
  const requestConfig: CompatibilityRequestConfig = {
    authHeader: extension?.authHeader ?? config?.authHeader ?? false,
  };
  if (model.headers || configured) requestConfig.headers = { ...model.headers, ...configured };
  return requestConfig;
}

export function configuredRequestAuthStatus(
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): AuthStatus | undefined {
  const value = extension?.apiKey ?? config?.apiKey;
  if (value === undefined) return undefined;
  if (isCommandConfigValue(value)) return { configured: true, source: "models_json_command" };
  const names = getConfigValueEnvVarNames(value);
  if (names.length > 0) {
    return isConfigValueConfigured(value)
      ? { configured: true, source: "environment", label: names.join(", ") }
      : { configured: false };
  }
  return {
    configured: true,
    source: extension?.apiKey !== undefined ? "fallback" : "models_json_key",
  };
}
