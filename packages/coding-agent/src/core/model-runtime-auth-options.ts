import {
  type Api,
  type AuthResult,
  type Model,
  type Models,
  ModelsError,
  type ModelsStreamTransforms,
  type Provider,
  type ProviderHeaders,
  type StreamOptions,
} from "@synthryn/sypi-ai";
import type { ModelConfig } from "./model-config.ts";
import {
  type CompatibilityRequestConfig,
  type ProviderConfigInput,
  resolveCompatibilityRequestConfig,
  resolveConfiguredModelHeaders,
} from "./provider-composer.ts";

export interface ModelRuntimeAuthOverrides {
  apiKey?: string;
  env?: Record<string, string>;
  /** Require this much remaining OAuth-token validity; defaults to five minutes. */
  minOAuthValidityMs?: number;
}

function mergeHeaders(
  base: ProviderHeaders | undefined,
  override: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
  if (!base && !override) return undefined;
  const merged = { ...base };
  for (const [name, value] of Object.entries(override ?? {})) {
    const lowerName = name.toLowerCase();
    for (const existingName of Object.keys(merged)) {
      if (existingName.toLowerCase() === lowerName) Reflect.deleteProperty(merged, existingName);
    }
    merged[name] = value;
  }
  return merged;
}

export function resolveModelRuntimeCompatibilityRequestConfig(
  model: Model<Api>,
  config: ModelConfig,
  extensionProviders: ReadonlyMap<string, ProviderConfigInput>,
): CompatibilityRequestConfig {
  return resolveCompatibilityRequestConfig(
    model,
    config.getProvider(model.provider),
    extensionProviders.get(model.provider),
  );
}

export async function resolveModelRuntimeAuth(
  models: Models,
  config: ModelConfig,
  extensionProviders: ReadonlyMap<string, ProviderConfigInput>,
  providerOrModel: string | Model<Api>,
  overrides: ModelRuntimeAuthOverrides,
): Promise<AuthResult | undefined> {
  if (typeof providerOrModel === "string") return models.getAuth(providerOrModel, overrides);
  const resolution = await models.getAuth(providerOrModel, overrides);
  if (!resolution) return undefined;
  const configuredHeaders = resolveConfiguredModelHeaders(
    providerOrModel,
    config.getProvider(providerOrModel.provider),
    extensionProviders.get(providerOrModel.provider),
    { ...resolution.env, ...overrides.env },
  );
  const headers = mergeHeaders(resolution.auth.headers, configuredHeaders);
  const auth = { ...resolution.auth };
  if (headers !== undefined) auth.headers = headers;
  return {
    ...resolution,
    auth,
  };
}

export async function prepareModelRuntimeRequest(
  models: Models,
  config: ModelConfig,
  extensionProviders: ReadonlyMap<string, ProviderConfigInput>,
  model: Model<Api>,
  options: (StreamOptions & ModelsStreamTransforms) | undefined,
): Promise<{ provider: Provider; model: Model<Api>; options: StreamOptions }> {
  const provider = models.getProvider(model.provider);
  if (!provider) throw new ModelsError("provider", `Unknown provider: ${model.provider}`);
  const authOverrides: ModelRuntimeAuthOverrides = {};
  if (options?.apiKey !== undefined) authOverrides.apiKey = options.apiKey;
  if (options?.env !== undefined) authOverrides.env = options.env;
  const resolution = await resolveModelRuntimeAuth(
    models,
    config,
    extensionProviders,
    model,
    authOverrides,
  );
  if (!resolution) throw new ModelsError("auth", `Provider is not configured: ${model.provider}`);

  const { transformHeaders, ...providerOptions } = options ?? {};
  let headers = mergeHeaders(resolution.auth.headers, providerOptions.headers);
  if (transformHeaders) headers = await transformHeaders(headers ?? {});
  const env =
    resolution.env || providerOptions.env
      ? { ...resolution.env, ...providerOptions.env }
      : undefined;
  const requestOptions: StreamOptions = { ...providerOptions };
  const apiKey = providerOptions.apiKey ?? resolution.auth.apiKey;
  if (apiKey !== undefined) requestOptions.apiKey = apiKey;
  if (headers !== undefined) requestOptions.headers = headers;
  if (env !== undefined) requestOptions.env = env;
  return {
    provider,
    model: resolution.auth.baseUrl ? { ...model, baseUrl: resolution.auth.baseUrl } : model,
    options: requestOptions,
  };
}
