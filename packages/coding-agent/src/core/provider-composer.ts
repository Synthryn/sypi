import {
  type Api,
  type ApiKeyAuth,
  type AssistantMessageEventStream,
  type AuthContext,
  type AuthInteraction,
  type AuthResult,
  type Context,
  type Credential,
  lazyStream,
  type Model,
  type ModelAuth,
  type OAuthAuth,
  type OAuthCredentials,
  type OAuthLoginCallbacks,
  type Provider,
  type ProviderHeaders,
  type RefreshModelsContext,
  type SimpleStreamOptions,
  type StreamOptions,
} from "@synthryn/sypi-ai";
import { getApiProvider } from "@synthryn/sypi-ai/compat";
import type {
  ModelConfig,
  ModelsJsonModel,
  ModelsJsonModelOverride,
  ModelsJsonProvider,
} from "./model-config.ts";
import { AUTH_HEADER_REQUIRES_API_KEY } from "./auth-guidance.ts";
import { RADIUS_PROVIDER_ID } from "./radius.ts";
import {
  clearConfigValueCache,
  getConfigValueEnvVarNames,
  isCommandConfigValue,
  isConfigValueConfigured,
  resolveConfigValueOrThrow,
  resolveHeadersOrThrow,
} from "./resolve-config-value.ts";

export interface ExtensionOAuthConfig {
  name: string;
  /** @deprecated Retained for extension source compatibility; ignored by canonical auth flows. */
  usesCallbackServer?: boolean;
  login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials>;
  refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials>;
  getApiKey(credentials: OAuthCredentials): string;
  modifyModels?(models: Model<Api>[], credentials: OAuthCredentials): Model<Api>[];
}

/** Input type for the extension registerProvider API. */
export interface ProviderConfigInput {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: Api;
  textVerbosity?: "low" | "medium" | "high";
  streamSimple?: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  headers?: Record<string, string>;
  authHeader?: boolean;
  oauth?: ExtensionOAuthConfig;
  models?: Array<{
    id: string;
    name: string;
    api?: Api;
    baseUrl?: string;
    reasoning: boolean;
    thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
    input: ("text" | "image")[];
    cost: Model<Api>["cost"];
    contextWindow: number;
    maxTokens: number;
    textVerbosity?: "low" | "medium" | "high";
    headers?: Record<string, string>;
    compat?: Model<Api>["compat"];
  }>;
  refreshModels?(
    context: RefreshModelsContext,
  ): Promise<NonNullable<ProviderConfigInput["models"]>>;
}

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

export const clearApiKeyCache = clearConfigValueCache;

function mergeCompat(
  base: Model<Api>["compat"],
  override: Model<Api>["compat"] | ModelsJsonModelOverride["compat"],
): Model<Api>["compat"] {
  if (!override) return base;
  const merged = { ...base, ...override } as NonNullable<Model<Api>["compat"]>;
  const baseNested = base as Record<string, unknown> | undefined;
  const overrideNested = override as Record<string, unknown>;
  const mergedNested = merged as Record<string, unknown>;
  for (const key of ["openRouterRouting", "vercelGatewayRouting", "chatTemplateKwargs"] as const) {
    const baseValue = baseNested?.[key];
    const overrideValue = overrideNested[key];
    if (
      (typeof baseValue === "object" && baseValue !== null) ||
      (typeof overrideValue === "object" && overrideValue !== null)
    ) {
      mergedNested[key] = {
        ...(baseValue as object | undefined),
        ...(overrideValue as object | undefined),
      };
    }
  }
  return merged;
}

function applyModelOverride(model: Model<Api>, override: ModelsJsonModelOverride): Model<Api> {
  const updated: Model<Api> = {
    ...model,
    name: override.name ?? model.name,
    reasoning: override.reasoning ?? model.reasoning,
    input: (override.input as ("text" | "image")[] | undefined) ?? model.input,
    cost: mergeModelCost(model.cost, override.cost),
    contextWindow: override.contextWindow ?? model.contextWindow,
    maxTokens: override.maxTokens ?? model.maxTokens,
    textVerbosity: override.textVerbosity ?? model.textVerbosity,
  };
  if (override.thinkingLevelMap) {
    updated.thinkingLevelMap = { ...model.thinkingLevelMap, ...override.thinkingLevelMap };
  }
  const compat = mergeCompat(model.compat, override.compat);
  if (compat !== undefined) updated.compat = compat;
  return updated;
}

function mergeModelCost(
  base: Model<Api>["cost"],
  override: ModelsJsonModelOverride["cost"],
): Model<Api>["cost"] {
  if (!override) return base;
  const cost: Model<Api>["cost"] = {
    input: override.input ?? base.input,
    output: override.output ?? base.output,
    cacheRead: override.cacheRead ?? base.cacheRead,
    cacheWrite: override.cacheWrite ?? base.cacheWrite,
  };
  const tiers = override.tiers ?? base.tiers;
  if (tiers !== undefined) cost.tiers = tiers;
  return cost;
}

function modelFromJson(
  providerId: string,
  definition: ModelsJsonModel,
  providerConfig: ModelsJsonProvider,
  defaults: Model<Api> | undefined,
): Model<Api> {
  const api = definition.api ?? providerConfig.api ?? defaults?.api;
  if (!api) {
    throw new Error(
      `provider ${providerId}, model ${definition.id}: no "api" specified; set it at provider or model level`,
    );
  }
  const baseUrl = definition.baseUrl ?? providerConfig.baseUrl ?? defaults?.baseUrl;
  if (!baseUrl)
    throw new Error(`provider ${providerId}: "baseUrl" is required when defining custom models`);
  if (definition.contextWindow !== undefined && definition.contextWindow <= 0) {
    throw new Error(`provider ${providerId}, model ${definition.id}: invalid contextWindow`);
  }
  if (definition.maxTokens !== undefined && definition.maxTokens <= 0) {
    throw new Error(`provider ${providerId}, model ${definition.id}: invalid maxTokens`);
  }
  const model: Model<Api> = {
    id: definition.id,
    name: definition.name ?? definition.id,
    api: api as Api,
    provider: providerId,
    baseUrl,
    reasoning: definition.reasoning ?? false,
    input: (definition.input ?? ["text"]) as ("text" | "image")[],
    cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: definition.contextWindow ?? 128000,
    maxTokens: definition.maxTokens ?? 16384,
    textVerbosity:
      definition.textVerbosity ?? providerConfig.textVerbosity ?? defaults?.textVerbosity,
  };
  if (definition.thinkingLevelMap !== undefined)
    model.thinkingLevelMap = definition.thinkingLevelMap;
  const compat = mergeCompat(providerConfig.compat, definition.compat);
  if (compat !== undefined) model.compat = compat;
  return model;
}

function applyModelsJson(
  providerId: string,
  baseModels: readonly Model<Api>[],
  config: ModelsJsonProvider | undefined,
): Model<Api>[] {
  if (!config) return [...baseModels];
  if (config.oauth && !config.baseUrl) {
    throw new Error(`provider ${providerId}: "baseUrl" is required when "oauth" is set`);
  }
  const hasOverrides = config.modelOverrides && Object.keys(config.modelOverrides).length > 0;
  if (
    !config.models?.length &&
    !config.baseUrl &&
    !config.headers &&
    !config.compat &&
    !hasOverrides &&
    !config.apiKey &&
    !config.oauth &&
    config.textVerbosity === undefined &&
    config.authHeader === undefined
  ) {
    throw new Error(
      `provider ${providerId}: must specify "baseUrl", "headers", "compat", "modelOverrides", or "models"`,
    );
  }

  const models: Model<Api>[] = baseModels.map((model) => {
    const updated: Model<Api> = {
      ...model,
      baseUrl:
        config.oauth === RADIUS_PROVIDER_ID ? model.baseUrl : (config.baseUrl ?? model.baseUrl),
      textVerbosity: config.textVerbosity ?? model.textVerbosity,
    };
    const compat = mergeCompat(model.compat, config.compat);
    if (compat !== undefined) updated.compat = compat;
    return updated;
  });
  for (const definition of config.models ?? []) {
    const existingIndex = models.findIndex((model) => model.id === definition.id);
    const defaults = existingIndex >= 0 ? models[existingIndex] : models[0];
    const model = modelFromJson(providerId, definition, config, defaults);
    if (existingIndex >= 0) models[existingIndex] = model;
    else models.push(model);
  }
  return models;
}

function applyExtension(
  providerId: string,
  models: readonly Model<Api>[],
  config: ProviderConfigInput | undefined,
): Model<Api>[] {
  if (!config) return [...models];
  if (!config.models) {
    const baseUrl = config.baseUrl;
    return models.map((model) => ({
      ...model,
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(config.textVerbosity === undefined ? {} : { textVerbosity: config.textVerbosity }),
    }));
  }
  return config.models.map((definition) => {
    const defaults = models.find((model) => model.id === definition.id) ?? models[0];
    const api = definition.api ?? config.api ?? defaults?.api;
    if (!api) {
      throw new Error(
        `provider ${providerId}, model ${definition.id}: no "api" specified; set it at provider or model level`,
      );
    }
    const baseUrl = definition.baseUrl ?? config.baseUrl ?? defaults?.baseUrl;
    if (!baseUrl)
      throw new Error(`provider ${providerId}: "baseUrl" is required when defining custom models`);
    const model: Model<Api> = {
      id: definition.id,
      name: definition.name,
      reasoning: definition.reasoning,
      input: definition.input,
      cost: definition.cost,
      contextWindow: definition.contextWindow,
      maxTokens: definition.maxTokens,
      textVerbosity: definition.textVerbosity ?? config.textVerbosity ?? defaults?.textVerbosity,
      api,
      provider: providerId,
      baseUrl,
    };
    if (definition.thinkingLevelMap !== undefined)
      model.thinkingLevelMap = definition.thinkingLevelMap;
    if (definition.headers !== undefined) model.headers = definition.headers;
    if (definition.compat !== undefined) model.compat = definition.compat;
    return model;
  });
}

function adaptOAuth(config: ExtensionOAuthConfig): OAuthAuth {
  return {
    name: config.name,
    login: async (callbacks) => {
      const extensionCallbacks: OAuthLoginCallbacks = {
        onAuth: (info) => callbacks.notify({ type: "auth_url", ...info }),
        onDeviceCode: (info) => callbacks.notify({ type: "device_code", ...info }),
        onPrompt: (prompt) => callbacks.prompt({ type: "text", ...prompt }),
        onProgress: (message) => callbacks.notify({ type: "progress", message }),
        onManualCodeInput: () =>
          callbacks.prompt({ type: "manual_code", message: "Paste the authorization code" }),
        onSelect: (prompt) => callbacks.prompt({ type: "select", ...prompt }),
      };
      if (callbacks.signal !== undefined) extensionCallbacks.signal = callbacks.signal;
      const credential = await config.login(extensionCallbacks);
      return { ...credential, type: "oauth" };
    },
    refresh: async (credential) => ({ ...(await config.refreshToken(credential)), type: "oauth" }),
    toAuth: async (credential) => ({ apiKey: config.getApiKey(credential) }),
  };
}

function withConfiguredAuth(
  auth: ModelAuth,
  headers: Record<string, string> | undefined,
  authHeader: boolean,
): ModelAuth {
  let mergedHeaders: ProviderHeaders | undefined =
    auth.headers || headers ? { ...auth.headers, ...headers } : undefined;
  if (authHeader && !auth.apiKey) throw new Error(AUTH_HEADER_REQUIRES_API_KEY);
  if (authHeader) mergedHeaders = { ...mergedHeaders, Authorization: `Bearer ${auth.apiKey}` };
  const configuredAuth: ModelAuth = { ...auth };
  if (mergedHeaders !== undefined) configuredAuth.headers = mergedHeaders;
  return configuredAuth;
}

function configuredApiKey(
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): string | undefined {
  return extension?.apiKey ?? config?.apiKey;
}

function authCheckFromSource(source: string | undefined) {
  return source === undefined ? { type: "api_key" as const } : { type: "api_key" as const, source };
}

function apiKeyAuthResult(
  apiKey: string,
  source: string,
  env: Record<string, string> | undefined,
): AuthResult {
  const result: AuthResult = { auth: { apiKey }, source };
  if (env !== undefined) result.env = env;
  return result;
}

function configuredHeaders(
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): Record<string, string> | undefined {
  if (!config?.headers && !extension?.headers) return undefined;
  return { ...config?.headers, ...extension?.headers };
}

async function configContextEnv(
  values: readonly string[],
  ctx: AuthContext,
  explicit?: Record<string, string>,
): Promise<Record<string, string> | undefined> {
  const env = { ...explicit };
  for (const name of new Set(values.flatMap(getConfigValueEnvVarNames))) {
    if (env[name] !== undefined) continue;
    const value = await ctx.env(name);
    if (value !== undefined) env[name] = value;
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

function composeApiKeyAuth(
  providerId: string,
  base: Provider | undefined,
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): ApiKeyAuth | undefined {
  const inherited = base?.auth.apiKey;
  const rawKey = configuredApiKey(config, extension);
  const oauth = extension?.oauth ?? base?.auth.oauth;
  // OAuth-only providers get no fabricated API-key login method.
  if (!inherited && rawKey === undefined && oauth) return undefined;
  const rawHeaders = configuredHeaders(config, extension);
  const authHeader = extension?.authHeader ?? config?.authHeader ?? false;
  return {
    name: inherited?.name ?? "API key",
    login:
      inherited?.login?.bind(inherited) ??
      (async (interaction: AuthInteraction) => ({
        type: "api_key",
        key: await interaction.prompt({ type: "secret", message: "Enter API key" }),
      })),
    check: async (input) => {
      if (input.credential) {
        if (inherited?.check) return inherited.check(input);
        if (input.credential.key) return { type: "api_key", source: "stored credential" };
        const resolved = await inherited?.resolve(input);
        return resolved ? authCheckFromSource(resolved.source) : undefined;
      }
      if (rawKey !== undefined) {
        if (isCommandConfigValue(rawKey)) return { type: "api_key", source: "configured API key" };
        const envNames = getConfigValueEnvVarNames(rawKey);
        for (const name of envNames) {
          if ((await input.ctx.env(name)) === undefined) return undefined;
        }
        return { type: "api_key", source: "configured API key" };
      }
      if (inherited?.check) return inherited.check(input);
      const resolved = await inherited?.resolve(input);
      return resolved ? authCheckFromSource(resolved.source) : undefined;
    },
    resolve: async (input) => {
      let result: AuthResult | undefined;
      if (input.credential) {
        result = inherited
          ? await inherited.resolve(input)
          : input.credential.key
            ? apiKeyAuthResult(input.credential.key, "stored credential", input.credential.env)
            : undefined;
      } else if (rawKey !== undefined) {
        const env = await configContextEnv([rawKey], input.ctx);
        const key = resolveConfigValueOrThrow(rawKey, `API key for provider "${providerId}"`, env);
        result = inherited
          ? await inherited.resolve({ ...input, credential: { type: "api_key", key } })
          : { auth: { apiKey: key }, source: "configured API key" };
      } else {
        result = await inherited?.resolve(input);
      }
      if (!result) return undefined;
      const explicitEnv = { ...input.credential?.env, ...result.env };
      const headerEnv = await configContextEnv(
        Object.values(rawHeaders ?? {}),
        input.ctx,
        explicitEnv,
      );
      const headers = resolveHeadersOrThrow(rawHeaders, `provider "${providerId}"`, headerEnv);
      return { ...result, auth: withConfiguredAuth(result.auth, headers, authHeader) };
    },
  };
}

function composeOAuthAuth(
  providerId: string,
  base: Provider | undefined,
  config: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput | undefined,
): OAuthAuth | undefined {
  const oauth = extension?.oauth ? adaptOAuth(extension.oauth) : base?.auth.oauth;
  if (!oauth) return undefined;
  const rawHeaders = configuredHeaders(config, extension);
  const authHeader = extension?.authHeader ?? config?.authHeader ?? false;
  return {
    ...oauth,
    toAuth: async (credential) => {
      const auth = await oauth.toAuth(credential);
      const env = credential["env"];
      const headers = resolveHeadersOrThrow(
        rawHeaders,
        `provider "${providerId}"`,
        typeof env === "object" && env !== null ? (env as Record<string, string>) : undefined,
      );
      return withConfiguredAuth(auth, headers, authHeader);
    },
  };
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

export function validateExtensionProvider(
  providerId: string,
  base: Provider | undefined,
  modelsConfig: ModelsJsonProvider | undefined,
  extension: ProviderConfigInput,
): void {
  if (extension.streamSimple && !extension.api) {
    throw new Error(`provider ${providerId}: "api" is required when registering streamSimple`);
  }
  applyExtension(
    providerId,
    applyModelsJson(providerId, base?.getModels() ?? [], modelsConfig),
    extension,
  );
}

/** Compose built-in, models.json, and extension layers without reading credentials. */
export function composeModelProvider(
  providerId: string,
  base: Provider | undefined,
  modelConfig: ModelConfig,
  extension: ProviderConfigInput | undefined,
): Provider {
  const config = modelConfig.getProvider(providerId);
  let extensionOAuthCredential: OAuthCredentials | undefined;
  let refreshedExtensionModels: ProviderConfigInput["models"];
  const currentExtension = (): ProviderConfigInput | undefined =>
    extension && refreshedExtensionModels
      ? { ...extension, models: refreshedExtensionModels }
      : extension;
  // models.json modelOverrides are the topmost user-config layer: they apply once,
  // after custom-model upserts, extension model replacement, and legacy OAuth projection.
  const getModels = () => {
    let models = applyExtension(
      providerId,
      applyModelsJson(providerId, base?.getModels() ?? [], config),
      currentExtension(),
    );
    if (extensionOAuthCredential && extension?.oauth?.modifyModels) {
      models = extension.oauth.modifyModels(models, extensionOAuthCredential);
    }
    return models.map((model) => {
      const override = config?.modelOverrides?.[model.id];
      return override ? applyModelOverride(model, override) : model;
    });
  };
  // Validate eagerly so registration/reload reports structural errors immediately.
  getModels();
  const apiKey = composeApiKeyAuth(providerId, base, config, extension);
  const oauth = composeOAuthAuth(providerId, base, config, extension);
  if (!apiKey && !oauth)
    throw new Error(`provider ${providerId}: no authentication method configured`);

  const supportsBaseApi = (model: Model<Api>) =>
    base?.getModels().some((entry) => entry.api === model.api) ?? false;
  const streamWith = (
    model: Model<Api>,
    context: Context,
    options: StreamOptions | undefined,
    simple: boolean,
  ): AssistantMessageEventStream =>
    lazyStream(model, async () => {
      if (extension?.streamSimple && model.api === extension.api) {
        return extension.streamSimple(model, context, options as SimpleStreamOptions);
      }
      if (base && supportsBaseApi(model)) {
        return simple
          ? base.streamSimple(model, context, options as SimpleStreamOptions)
          : base.stream(model, context, options);
      }
      const api = getApiProvider(model.api);
      if (!api) throw new Error(`no API provider registered for api: ${model.api}`);
      return simple
        ? api.streamSimple(model, context, options as SimpleStreamOptions)
        : api.stream(model, context, options);
    });

  const provider: { -readonly [Key in keyof Provider]: Provider[Key] } = {
    id: providerId,
    name: extension?.name ?? config?.name ?? base?.name ?? extension?.oauth?.name ?? providerId,
    auth: { ...(apiKey ? { apiKey } : {}), ...(oauth ? { oauth } : {}) },
    getModels,
    stream: (model, context, options) => streamWith(model, context, options, false),
    streamSimple: (model, context, options) => streamWith(model, context, options, true),
  };
  const baseUrl = extension?.baseUrl ?? config?.baseUrl ?? base?.baseUrl;
  if (baseUrl !== undefined) provider.baseUrl = baseUrl;
  if (base?.headers !== undefined) provider.headers = base.headers;
  if (base?.refreshModels || extension?.refreshModels || extension?.oauth?.modifyModels) {
    provider.refreshModels = async (context) => {
      await base?.refreshModels?.(context);
      if (extension?.refreshModels) {
        const refreshed = await extension.refreshModels(context);
        if (!context.signal?.aborted) {
          // Validate before publishing the new synchronous list.
          applyExtension(providerId, applyModelsJson(providerId, base?.getModels() ?? [], config), {
            ...extension,
            models: refreshed,
          });
          refreshedExtensionModels = refreshed;
        }
      }
      extensionOAuthCredential =
        context.credential?.type === "oauth" ? context.credential : undefined;
    };
  }
  // oxlint-disable-next-line typescript/unbound-method -- filterModels is a closure; re-invoked as filterModels(models, credential)
  const filterModels = base?.filterModels;
  if (filterModels) {
    provider.filterModels = (models, credential: Credential | undefined) =>
      filterModels(models, credential);
  }
  return provider;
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

export interface CompatibilityRequestConfig {
  headers?: ProviderHeaders;
  authHeader: boolean;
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
  const value = configuredApiKey(config, extension);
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
